package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	managerpkg "sahayiai/remote/manager"
)

const (
	kettuBridgeHost        = "127.0.0.1"
	kettuBridgePath        = "/kettu"
	kettuBridgeSubprotocol = "sahayi-manager-v1"
	kettuBridgeDefaultPort = 9761
)

var (
	localSecretPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
	secretEnvPattern   = regexp.MustCompile(`^SAHAYI_KETTU_SECRET(?:_[A-Z0-9_]+)?$`)
)

type kettuBridge struct {
	secret       string
	server       *http.Server
	port         int
	mu           sync.Mutex
	conn         *websocket.Conn
	write        sync.Mutex
	ready        bool
	capabilities []string
	wait         map[string]chan kettuResult
}

type kettuHello struct {
	Type         string   `json:"type"`
	Version      int      `json:"version"`
	Secret       string   `json:"secret"`
	Name         string   `json:"name"`
	Capabilities []string `json:"capabilities"`
}

type kettuRequest struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	Action    string `json:"action"`
	SessionID string `json:"session_id,omitempty"`
	Text      string `json:"text,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	Mode      string `json:"mode,omitempty"`
}

type kettuResult struct {
	Type      string               `json:"type"`
	ID        string               `json:"id"`
	Error     string               `json:"error,omitempty"`
	SessionID string               `json:"session_id,omitempty"`
	Sessions  []managerpkg.Session `json:"sessions,omitempty"`
	Messages  []managerpkg.Message `json:"messages,omitempty"`
}

func isKettuLoopbackAddr(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func readLocalPairingSecret(source string) (string, error) {
	if strings.HasPrefix(source, "env:") {
		name := strings.TrimPrefix(source, "env:")
		if !secretEnvPattern.MatchString(name) {
			return "", errors.New("secret_permissions")
		}
		secret, present := os.LookupEnv(name)
		_ = os.Unsetenv(name)
		if !present {
			return "", errors.New("secret_unavailable")
		}
		if !localSecretPattern.MatchString(secret) {
			return "", errors.New("secret_format")
		}
		return secret, nil
	}
	// Windows file mode bits are not an owner-only access proof. Require the
	// dedicated local environment input there instead of accepting a weak file.
	if runtime.GOOS == "windows" {
		return "", errors.New("secret_permissions")
	}
	info, err := os.Lstat(source)
	if err != nil {
		return "", errors.New("secret_unavailable")
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Mode().Perm() != 0o600 {
		return "", errors.New("secret_permissions")
	}
	data, err := os.ReadFile(source)
	if err != nil {
		return "", errors.New("secret_unavailable")
	}
	secret := strings.TrimSpace(string(data))
	if !localSecretPattern.MatchString(secret) {
		return "", errors.New("secret_format")
	}
	return secret, nil
}

func newKettuBridge(secret string) *kettuBridge {
	return &kettuBridge{secret: secret, wait: make(map[string]chan kettuResult)}
}

func (b *kettuBridge) Start() error {
	return b.StartAt(kettuBridgeDefaultPort)
}

func (b *kettuBridge) StartAt(port int) error {
	if port < 1 || port > 65535 || !localSecretPattern.MatchString(b.secret) {
		return errors.New("invalid_request")
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(kettuBridgeHost, strconv.Itoa(port)))
	if err != nil {
		return errors.New("address_unavailable")
	}
	mux := http.NewServeMux()
	mux.HandleFunc(kettuBridgePath, b.accept)
	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	b.mu.Lock()
	if b.server != nil {
		b.mu.Unlock()
		_ = listener.Close()
		return errors.New("address_unavailable")
	}
	b.server = server
	b.port = port
	b.mu.Unlock()
	go func() { _ = server.Serve(listener) }()
	return nil
}

func (b *kettuBridge) Online() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.ready && b.conn != nil
}

func (b *kettuBridge) Close() {
	b.mu.Lock()
	server := b.server
	b.server = nil
	b.port = 0
	b.mu.Unlock()
	if server != nil {
		_ = server.Close()
	}
	b.mu.Lock()
	conn := b.conn
	b.conn = nil
	b.ready = false
	for id, waiter := range b.wait {
		delete(b.wait, id)
		waiter <- kettuResult{ID: id, Error: "unavailable"}
	}
	b.mu.Unlock()
	if conn != nil {
		_ = conn.CloseNow()
	}
}

func (b *kettuBridge) accept(w http.ResponseWriter, request *http.Request) {
	b.mu.Lock()
	port := b.port
	b.mu.Unlock()
	expectedHost := net.JoinHostPort(kettuBridgeHost, strconv.Itoa(port))
	if port == 0 || request.URL.Path != kettuBridgePath || request.Host != expectedHost || request.URL.RawQuery != "" || request.URL.Fragment != "" || request.Method != http.MethodGet || request.RemoteAddr == "" || !isKettuLoopbackAddr(request.RemoteAddr) {
		http.Error(w, "not_found", http.StatusNotFound)
		return
	}
	conn, err := websocket.Accept(w, request, &websocket.AcceptOptions{Subprotocols: []string{kettuBridgeSubprotocol}})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 * 1024)
	ctx, cancel := context.WithTimeout(request.Context(), 10*time.Second)
	var hello kettuHello
	if err := wsjson.Read(ctx, conn, &hello); err != nil {
		cancel()
		return
	}
	cancel()
	if hello.Type != "hello" || hello.Version != 1 || !localSecretPattern.MatchString(hello.Secret) || subtle.ConstantTimeCompare([]byte(hello.Secret), []byte(b.secret)) != 1 {
		_ = conn.Close(websocket.StatusPolicyViolation, "unauthorized")
		return
	}
	if conn.Subprotocol() != kettuBridgeSubprotocol {
		_ = conn.Close(websocket.StatusPolicyViolation, "invalid_subprotocol")
		return
	}
	b.mu.Lock()
	old := b.conn
	b.conn = conn
	b.capabilities = normalizeKettuCapabilities(hello.Capabilities)
	b.ready = true
	b.mu.Unlock()
	if old != nil {
		_ = old.CloseNow()
	}
	writeCtx, done := context.WithTimeout(request.Context(), 5*time.Second)
	b.writeJSON(writeCtx, conn, map[string]any{"type": "ready", "version": 1})
	done()
	defer b.connectionLost(conn)
	for {
		var value map[string]any
		if err := wsjson.Read(request.Context(), conn, &value); err != nil {
			return
		}
		frameType, _ := value["type"].(string)
		if frameType != "result" && frameType != "changed" {
			continue
		}
		if frameType == "changed" {
			continue
		}
		var result kettuResult
		data, err := json.Marshal(value)
		if err != nil || json.Unmarshal(data, &result) != nil {
			continue
		}
		b.mu.Lock()
		waiter := b.wait[result.ID]
		if waiter != nil {
			delete(b.wait, result.ID)
		}
		b.mu.Unlock()
		if waiter != nil {
			waiter <- result
		}
	}
}

func (b *kettuBridge) connectionLost(conn *websocket.Conn) {
	b.mu.Lock()
	if b.conn == conn {
		b.conn = nil
		b.ready = false
		b.capabilities = nil
		for id, waiter := range b.wait {
			delete(b.wait, id)
			waiter <- kettuResult{ID: id, Error: "unavailable"}
		}
	}
	b.mu.Unlock()
}

func (b *kettuBridge) writeJSON(ctx context.Context, conn *websocket.Conn, value any) error {
	b.write.Lock()
	defer b.write.Unlock()
	return wsjson.Write(ctx, conn, value)
}

func (b *kettuBridge) Capabilities() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]string(nil), b.capabilities...)
}

func (b *kettuBridge) Execute(ctx context.Context, request managerpkg.Request) managerpkg.Result {
	if request.Action == "session.start" && request.Mode != "" && request.Mode != "ask" && request.Mode != "always_ask" {
		return managerpkg.Result{Error: "unsupported_mode"}
	}
	if request.Action != "session.list" && request.Action != "session.read" && request.Action != "session.start" && request.Action != "session.send" && request.Action != "session.stop" {
		return managerpkg.Result{Error: "unsupported"}
	}
	b.mu.Lock()
	allowed := containsCapability(b.capabilities, request.Action)
	b.mu.Unlock()
	if !allowed {
		return managerpkg.Result{Error: "unsupported"}
	}
	if request.Action != "session.list" && request.Action != "session.start" && strings.TrimSpace(request.SessionID) == "" {
		return managerpkg.Result{Error: "missing_session"}
	}
	if len([]byte(request.Text)) > 8192 {
		return managerpkg.Result{Error: "invalid_request"}
	}
	id := localRequestID()
	resultWaiter := make(chan kettuResult, 1)
	b.mu.Lock()
	conn := b.conn
	if !b.ready || conn == nil {
		b.mu.Unlock()
		return managerpkg.Result{ID: id, Error: "unavailable"}
	}
	b.wait[id] = resultWaiter
	b.mu.Unlock()
	payload := kettuRequest{Type: "request", ID: id, Action: request.Action, SessionID: request.SessionID, Text: request.Text, Workspace: request.Workspace, Mode: request.Mode}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	err := b.writeJSON(writeCtx, conn, payload)
	cancel()
	if err != nil {
		b.mu.Lock()
		delete(b.wait, id)
		b.mu.Unlock()
		return managerpkg.Result{ID: id, Error: "unavailable"}
	}
	select {
	case reply := <-resultWaiter:
		return managerpkg.Result{ID: id, Error: normalizeKettuError(reply.Error), SessionID: reply.SessionID, Sessions: reply.Sessions, Messages: reply.Messages}
	case <-ctx.Done():
		b.mu.Lock()
		delete(b.wait, id)
		b.mu.Unlock()
		return managerpkg.Result{ID: id, Error: "timeout"}
	}
}

func normalizeKettuCapabilities(values []string) []string {
	allowed := map[string]bool{"session.list": true, "session.read": true, "session.start": true, "session.send": true, "session.stop": true}
	seen := make(map[string]bool)
	result := make([]string, 0, len(values))
	for _, value := range values {
		if allowed[value] && !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	return result
}

func containsCapability(values []string, needle string) bool {
	for _, value := range values {
		if value == needle {
			return true
		}
	}
	return false
}

func normalizeKettuError(value string) string {
	switch strings.ToUpper(strings.TrimSpace(value)) {
	case "":
		return ""
	case "NOT_FOUND":
		return "not_found"
	case "UNAUTHORIZED", "WRITE_DISABLED":
		return "permission_denied"
	case "UNSUPPORTED_ACTION":
		return "unsupported"
	case "UNSUPPORTED_MODE":
		return "unsupported_mode"
	case "INVALID_REQUEST", "INVALID_ARGUMENT":
		return "invalid_request"
	case "BUSY":
		return "busy"
	case "DUPLICATE":
		return "duplicate"
	default:
		return "unavailable"
	}
}

func localRequestID() string {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return fmt.Sprintf("manager-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(value[:])
}
