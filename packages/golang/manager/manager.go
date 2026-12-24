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

type Request struct {
	ManagerID string `json:"manager_id,omitempty"`
	Action    string `json:"action"`
	SessionID string `json:"session_id,omitempty"`
	Text      string `json:"text,omitempty"`
	Mode      string `json:"mode,omitempty"`
	Workspace string `json:"workspace,omitempty"`
}

type Result struct {
	ID        string     `json:"request_id,omitempty"`
	Error     string     `json:"error,omitempty"`
	SessionID string     `json:"session_id,omitempty"`
	Managers  []Manifest `json:"managers,omitempty"`
	Sessions  []Session  `json:"sessions,omitempty"`
	Messages  []Message  `json:"messages,omitempty"`
	Approvals []Approval `json:"approvals,omitempty"`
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
	ManagerID  string `json:"manager_id,omitempty"`
	Action     string `json:"action,omitempty"`
	SessionID  string `json:"session_id,omitempty"`
	Text       string `json:"text,omitempty"`
	Mode       string `json:"mode,omitempty"`
	Workspace  string `json:"workspace,omitempty"`
}

func (r Request) validate() error {
	allowed := map[string]bool{
		"manager.list": true, "session.list": true, "session.read": true,
		"session.start": true, "session.send": true, "session.stop": true,
		"approval.respond": true,
	}
	if !allowed[r.Action] {
		return errors.New("unsupported_action")
	}
	if len(r.Text) > 8192 || len(r.Workspace) > 1024 || len(r.SessionID) > 256 || len(r.ManagerID) > 256 {
		return errors.New("invalid_request")
	}
	if r.Action != "manager.list" && r.Action != "session.list" && r.SessionID == "" && r.Action != "session.start" {
		return errors.New("missing_session")
	}
	if r.Action == "approval.respond" {
		return errors.New("unsupported_action")
	}
	return nil
}

func Call(ctx context.Context, server, accessToken, deviceID string, req Request) (Result, error) {
	if strings.TrimSpace(server) == "" || strings.TrimSpace(accessToken) == "" || strings.TrimSpace(deviceID) == "" {
		return Result{}, ErrUnauthorized
	}
	if err := req.validate(); err != nil {
		return Result{}, err
	}
	origin, err := url.Parse(server)
	if err != nil || origin.Host == "" || origin.User != nil || origin.RawQuery != "" || origin.Fragment != "" {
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
	if err != nil || socketURL.User != nil || (socketURL.Scheme != "wss" && !(socketURL.Scheme == "ws" && origin.Scheme == "http")) {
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
	handshakeID := randomRequestID()
	if err := socket.Write(dialCtx, websocket.MessageText, mustJSON(frame{Type: "manager_handshake", RequestID: handshakeID, ClientPub: public})); err != nil {
		return Result{}, err
	}
	var handshake frame
	for {
		if err := readJSON(dialCtx, socket, &handshake); err != nil {
			return Result{}, err
		}
		if handshake.Type == "manager_result" && handshake.RequestID == handshakeID {
			break
		}
	}
	cipher, err := DeriveSession(private, handshake.NodePub)
	if err != nil {
		return Result{}, err
	}
	requestID := randomRequestID()
	plain, err := json.Marshal(Request{ManagerID: req.ManagerID, Action: req.Action, SessionID: req.SessionID, Text: req.Text, Mode: req.Mode, Workspace: req.Workspace})
	if err != nil {
		return Result{}, err
	}
	nonce, sealed, err := cipher.Encrypt(plain)
	if err != nil {
		return Result{}, err
	}
	if err := socket.Write(dialCtx, websocket.MessageText, mustJSON(frame{Type: "manager_request", RequestID: requestID, Nonce: nonce, Ciphertext: sealed})); err != nil {
		return Result{}, err
	}
	for {
		var response frame
		if err := readJSON(dialCtx, socket, &response); err != nil {
			return Result{}, err
		}
		if response.Type != "manager_result" || response.RequestID != requestID {
			continue
		}
		data, err := cipher.Decrypt(response.Nonce, response.Ciphertext)
		if err != nil {
			return Result{}, err
		}
		var result Result
		if err := json.Unmarshal(data, &result); err != nil {
			return Result{}, err
		}
		result.ID = response.RequestID
		return result, nil
	}
}

type frameResult struct {
	Type      string `json:"type"`
	RequestID string `json:"request_id"`
	Result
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
	if _, err := rand.Read(value[:]); err != nil {
		return fmt.Sprintf("%032x", uint64(time.Now().UnixNano()))
	}
	value[6] = (value[6] & 15) | 64
	value[8] = (value[8] & 63) | 128
	data := fmt.Sprintf("%x", value)
	return data[:8] + "-" + data[8:12] + "-" + data[12:16] + "-" + data[16:20] + "-" + data[20:]
}
