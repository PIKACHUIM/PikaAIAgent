package manager

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
)

const Protocol = "sahayi-remote-v1"

var ErrUnauthorized = errors.New("manager authorization failed")
var ErrUnavailable = errors.New("manager unavailable")

type Manifest struct {
	ID           string   `json:"id"`
	Provider     string   `json:"provider"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	Status       string   `json:"status"`
	Capabilities []string `json:"capabilities"`
}

type Session struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Agent string `json:"agent"`
	State string `json:"state"`
}

type Message struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

type Approval struct {
	ID        string `json:"id"`
	SessionID string `json:"session_id"`
	Text      string `json:"text"`
}

type ModelOption struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Active bool   `json:"active"`
}

type FileEntry struct {
	Name      string `json:"name"`
	Directory bool   `json:"directory"`
}

type Request struct {
	PairingKey string `json:"-"`
	TrustRelay bool   `json:"-"`
	Path       string `json:"path,omitempty"`
	Revision   string `json:"revision,omitempty"`
	ProfileID  string `json:"profile_id,omitempty"`
	ManagerID  string `json:"manager_id,omitempty"`
	Action     string `json:"action"`
	SessionID  string `json:"session_id,omitempty"`
	Text       string `json:"text,omitempty"`
	Mode       string `json:"mode,omitempty"`
	Workspace  string `json:"workspace,omitempty"`
}

type Result struct {
	Entries   []FileEntry   `json:"entries,omitempty"`
	Text      string        `json:"text,omitempty"`
	Revision  string        `json:"revision,omitempty"`
	Limited   bool          `json:"limited,omitempty"`
	Models    []ModelOption `json:"models,omitempty"`
	ID        string        `json:"request_id,omitempty"`
	Error     string        `json:"error,omitempty"`
	SessionID string        `json:"session_id,omitempty"`
	Managers  []Manifest    `json:"managers,omitempty"`
	Sessions  []Session     `json:"sessions,omitempty"`
	Messages  []Message     `json:"messages,omitempty"`
	Approvals []Approval    `json:"approvals,omitempty"`
}

type frame struct {
	Type       string `json:"type"`
	Version    int    `json:"version,omitempty"`
	Ticket     string `json:"ticket,omitempty"`
	ClientPub  string `json:"client_pub,omitempty"`
	NodePub    string `json:"node_pub,omitempty"`
	Nonce      string `json:"nonce,omitempty"`
	Ciphertext string `json:"ciphertext,omitempty"`
	DeviceID   string `json:"device_id,omitempty"`
	RequestID  string `json:"request_id,omitempty"`
	Error      string `json:"error,omitempty"`
}

func (r Request) Validate() error {
	if len(r.Text) > 8192 || len(r.Workspace) > 1024 || len(r.SessionID) > 256 || len(r.ManagerID) > 256 || len(r.ProfileID) > 256 {
		return errors.New("invalid_request")
	}
	if r.Action != "manager.list" && strings.TrimSpace(r.ManagerID) == "" {
		return errors.New("missing_manager")
	}
	switch r.Mode {
	case "", "always_ask", "auto", "dont_ask", "plan", "accept_edits":
	default:
		return errors.New("unsupported_mode")
	}
	switch r.Action {
	case "file.list", "file.read", "file.write":
		if r.Path == "" || len(r.Path) > 1024 || (r.Action == "file.write" && len(r.Revision) != 64) {
			return errors.New("invalid_file_request")
		}
	case "session.read", "session.send", "session.stop":
		if strings.TrimSpace(r.SessionID) == "" {
			return errors.New("missing_session")
		}
	case "model.switch":
		if strings.TrimSpace(r.ProfileID) == "" {
			return errors.New("missing_profile")
		}
	case "manager.list", "session.list", "session.start", "model.list":
	default:
		return errors.New("unsupported_action")
	}
	if r.Action == "session.send" && strings.TrimSpace(r.Text) == "" {
		return errors.New("invalid_text")
	}
	return nil
}

func Call(ctx context.Context, server, accessToken, deviceID string, req Request) (Result, error) {
	if strings.TrimSpace(server) == "" || strings.TrimSpace(accessToken) == "" || strings.TrimSpace(deviceID) == "" {
		return Result{}, ErrUnauthorized
	}
	if (req.PairingKey == "") != req.TrustRelay || (req.TrustRelay && !strings.HasPrefix(server, "https://")) {
		return Result{}, ErrUnauthorized
	}
	if err := req.Validate(); err != nil {
		return Result{}, err
	}
	origin, err := url.Parse(server)
	if err != nil || origin.Hostname() == "" || origin.User != nil || origin.RawQuery != "" || origin.Fragment != "" || !secureOrigin(origin) || strings.ContainsAny(deviceID, "/\\?#%") || deviceID == "." || deviceID == ".." {
		return Result{}, errors.New("invalid_server")
	}
	base := *origin
	base.Path = strings.TrimRight(base.Path, "/")
	ticketURL := base
	ticketURL.Path = strings.TrimRight(base.Path, "/") + "/api/remote/v1/devices/" + url.PathEscape(deviceID) + "/connection-tickets"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, ticketURL.String(), nil)
	if err != nil {
		return Result{}, err
	}
	request.Header.Set("Authorization", "Bearer "+accessToken)
	request.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return Result{}, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return Result{}, ErrUnauthorized
	}
	if response.StatusCode != http.StatusCreated {
		return Result{}, fmt.Errorf("ticket_http_%d", response.StatusCode)
	}
	var ticket struct {
		Ticket    string `json:"ticket"`
		SocketURL string `json:"socket_url"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&ticket); err != nil {
		return Result{}, err
	}
	if len(ticket.Ticket) != 64 || ticket.SocketURL == "" {
		return Result{}, errors.New("invalid_ticket")
	}
	socketURL, err := url.Parse(ticket.SocketURL)
	if err != nil || socketURL.Hostname() == "" || socketURL.User != nil || socketURL.RawQuery != "" || socketURL.Fragment != "" || (socketURL.Scheme != "wss" && !(socketURL.Scheme == "ws" && origin.Scheme == "http" && socketURL.Host == origin.Host)) {
		return Result{}, errors.New("insecure_socket")
	}
	dialCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	dialOptions := &websocket.DialOptions{Subprotocols: []string{Protocol}}
	socket, _, err := websocket.Dial(dialCtx, ticket.SocketURL, dialOptions)
	if err != nil {
		return Result{}, err
	}
	defer socket.Close(websocket.StatusNormalClosure, "done")
	socket.SetReadLimit(64 * 1024)
	if err := socket.Write(dialCtx, websocket.MessageText, mustJSON(frame{Type: "auth", Version: 1, Ticket: ticket.Ticket})); err != nil {
		return Result{}, err
	}
	var ready frame
	if err := readJSON(dialCtx, socket, &ready); err != nil {
		return Result{}, err
	}
	if ready.Type != "ready" || ready.DeviceID != deviceID {
		return Result{}, ErrUnauthorized
	}
	private, public, err := NewHandshake()
	if err != nil {
		return Result{}, err
	}
	// One short-lived connection, one correlated handshake and one operation.
	id := randomRequestID()
	exchange := func(out frame) (frame, error) {
		out.RequestID = id
		if err := socket.Write(dialCtx, websocket.MessageText, mustJSON(out)); err != nil {
			return frame{}, err
		}
		for {
			var in frame
			if err := readJSON(dialCtx, socket, &in); err != nil {
				return frame{}, fmt.Errorf("%s: %w", out.Type, err)
			}
			if in.Type != "manager_result" || in.RequestID != id {
				continue
			}
			switch in.Error {
			case "":
				return in, nil
			case "unauthorized":
				return frame{}, ErrUnauthorized
			case "unavailable":
				return frame{}, ErrUnavailable
			case "busy", "duplicate", "expired":
				return frame{}, errors.New(in.Error)
			default:
				return frame{}, errors.New("manager_protocol_error")
			}
		}
	}
	handshake, err := exchange(frame{Type: "manager_handshake", ClientPub: public})
	if err != nil {
		return Result{}, err
	}
	cipher, err := DeriveSession(private, handshake.NodePub, deviceID, id, req.PairingKey)
	if err != nil {
		return Result{}, err
	}
	plain, err := json.Marshal(req)
	if err != nil {
		return Result{}, err
	}
	nonce, sealed, err := cipher.Seal("request", plain)
	if err != nil {
		return Result{}, err
	}
	managerFrameResult, err := exchange(frame{Type: "manager_request", Nonce: nonce, Ciphertext: sealed})
	if err != nil {
		return Result{}, err
	}
	data, err := cipher.Open("result", managerFrameResult.Nonce, managerFrameResult.Ciphertext)
	if err != nil {
		return Result{}, err
	}
	var result Result
	if err := json.Unmarshal(data, &result); err != nil || result.ID != id {
		return Result{}, errors.New("invalid_result")
	}
	return result, nil
}

func secureOrigin(u *url.URL) bool {
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")
}

func readJSON(ctx context.Context, socket *websocket.Conn, dst any) error {
	kind, payload, err := socket.Read(ctx)
	if err != nil {
		return err
	}
	if kind != websocket.MessageText {
		return errors.New("invalid_frame")
	}
	return json.Unmarshal(payload, dst)
}

func mustJSON(v any) []byte {
	data, _ := json.Marshal(v)
	return data
}

func randomRequestID() string {
	var value [16]byte
	rand.Read(value[:])
	value[6] = (value[6] & 15) | 64
	value[8] = (value[8] & 63) | 128
	data := fmt.Sprintf("%x", value)
	return data[:8] + "-" + data[8:12] + "-" + data[12:16] + "-" + data[16:20] + "-" + data[20:]
}
