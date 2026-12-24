package relay

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const protocol = "sahayi-remote-v1"
const ticketTTL = 30 * time.Second

var deviceID = regexp.MustCompile(`^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

var online = []byte(`{"type":"presence","online":true}`)
var offline = []byte(`{"type":"presence","online":false}`)

type ticket struct {
	device, role string
	expires      time.Time
}

type peer struct {
	conn           *websocket.Conn
	role           string
	queue          chan []byte
	screenSession  string
	fileRequestIDs []string
}

type room struct {
	node      *peer
	clients   map[*peer]bool
	inventory []byte
}

type relay struct {
	secret  string
	mu      sync.Mutex
	tickets map[[32]byte]ticket
	rooms   map[string]*room
	revoked map[string]time.Time
}

func newRelay(secret string) *relay {
	return &relay{secret: secret, tickets: make(map[[32]byte]ticket), rooms: make(map[string]*room), revoked: make(map[string]time.Time)}
}

func (r *relay) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /internal/remote/v1/{device}", r.issue)
	mux.HandleFunc("DELETE /internal/remote/v1/{device}", r.revoke)
	mux.HandleFunc("GET /api/remote/v1/socket/{device}", r.socket)
	return mux
}

func Handler(secret string) http.Handler                            { return newRelay(secret).routes() }
func NewCenter() *relay                                             { return newRelay("") }
func (r *relay) ServeHTTP(w http.ResponseWriter, req *http.Request) { r.socket(w, req) }

func (r *relay) authorize(w http.ResponseWriter, req *http.Request) bool {
	if subtle.ConstantTimeCompare([]byte(req.Header.Get("Authorization")), []byte("Bearer "+r.secret)) != 1 {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return false
	}
	if !deviceID.MatchString(req.PathValue("device")) {
		http.Error(w, "Invalid device", http.StatusBadRequest)
		return false
	}
	return true
}

func (r *relay) issue(w http.ResponseWriter, req *http.Request) {
	if !r.authorize(w, req) {
		return
	}
	var body struct {
		Role string `json:"role"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, req.Body, 256)).Decode(&body) != nil || (body.Role != "node" && body.Role != "client") {
		http.Error(w, "Invalid role", http.StatusBadRequest)
		return
	}
	issued, status := r.Issue(req.PathValue("device"), body.Role)
	if status != http.StatusCreated {
		http.Error(w, http.StatusText(status), status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(issued)
}

type IssuedTicket struct {
	Ticket    string `json:"ticket"`
	ExpiresAt string `json:"expires_at"`
	SocketURL string `json:"socket_url,omitempty"`
}

func (r *relay) Issue(device, role string) (IssuedTicket, int) {
	if !deviceID.MatchString(device) || (role != "node" && role != "client") {
		return IssuedTicket{}, http.StatusBadRequest
	}
	value, err := randomHex()
	if err != nil {
		return IssuedTicket{}, http.StatusInternalServerError
	}
	now := time.Now()
	expires := now.Add(ticketTTL)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.revoked[device].After(now) {
		return IssuedTicket{}, http.StatusGone
	}
	for id, deadline := range r.revoked {
		if !deadline.After(now) {
			delete(r.revoked, id)
		}
	}
	count := 0
	for key, t := range r.tickets {
		if !t.expires.After(now) {
			delete(r.tickets, key)
		} else if t.device == device {
			count++
		}
	}
	if count >= 16 || len(r.tickets) >= 4096 {
		return IssuedTicket{}, http.StatusTooManyRequests
	}
	r.tickets[sha256.Sum256([]byte(value))] = ticket{device, role, expires}
	return IssuedTicket{Ticket: value, ExpiresAt: expires.UTC().Format(time.RFC3339Nano)}, http.StatusCreated
}

func randomHex() (string, error) {
	var buf [32]byte
	_, err := rand.Read(buf[:])
	return hex.EncodeToString(buf[:]), err
}

func (r *relay) revoke(w http.ResponseWriter, req *http.Request) {
	if !r.authorize(w, req) {
		return
	}
	r.Revoke(req.PathValue("device"))
	w.WriteHeader(http.StatusNoContent)
}

func (r *relay) Revoke(device string) {
	r.mu.Lock()
	r.revoked[device] = time.Now().Add(2 * ticketTTL)
	for key, t := range r.tickets {
		if t.device == device {
			delete(r.tickets, key)
		}
	}
	current := r.rooms[device]
	delete(r.rooms, device)
	r.mu.Unlock()
	if current != nil {
		if current.node != nil {
			_ = current.node.conn.CloseNow()
		}
		for client := range current.clients {
			_ = client.conn.CloseNow()
		}
	}
}

func (r *relay) socket(w http.ResponseWriter, req *http.Request) {
	device := req.PathValue("device")
	if !deviceID.MatchString(device) || req.Header.Get("Sec-WebSocket-Protocol") != protocol {
		http.Error(w, "Invalid socket request", http.StatusBadRequest)
		return
	}
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{Subprotocols: []string{protocol}, InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 * 1024)
	ctx, cancel := context.WithTimeout(req.Context(), 5*time.Second)
	kind, data, err := conn.Read(ctx)
	cancel()
	var credential struct {
		Type    string `json:"type"`
		Version int    `json:"version"`
		Ticket  string `json:"ticket"`
	}
	if err != nil || kind != websocket.MessageText || json.Unmarshal(data, &credential) != nil || credential.Type != "auth" || credential.Version != 1 || len(credential.Ticket) != 64 {
		return
	}
	key := sha256.Sum256([]byte(credential.Ticket))
	r.mu.Lock()
	t, found := r.tickets[key]
	if !found || t.device != device || !t.expires.After(time.Now()) {
		r.mu.Unlock()
		_ = conn.Close(websocket.StatusPolicyViolation, "Invalid ticket")
		return
	}
	delete(r.tickets, key)
	current := r.rooms[device]
	if current == nil {
		current = &room{clients: make(map[*peer]bool)}
		r.rooms[device] = current
	}
	if len(current.clients) >= 10 && t.role == "client" {
		r.mu.Unlock()
		return
	}
	p := &peer{conn: conn, role: t.role, queue: make(chan []byte, 32)}
	var connectionID [16]byte
	if _, err := rand.Read(connectionID[:]); err != nil {
		r.mu.Unlock()
		return
	}
	connectionID[6] = (connectionID[6] & 15) | 64
	connectionID[8] = (connectionID[8] & 63) | 128
	rawID := hex.EncodeToString(connectionID[:])
	formattedID := rawID[:8] + "-" + rawID[8:12] + "-" + rawID[12:16] + "-" + rawID[16:20] + "-" + rawID[20:]
	ready, _ := json.Marshal(map[string]string{"type": "ready", "device_id": device, "connection_id": formattedID})
	p.queue <- ready
	if t.role == "node" {
		if current.node != nil {
			_ = current.node.conn.CloseNow()
		}
		current.node = p
		current.inventory = nil
		current.broadcast(online)
	} else {
		current.clients[p] = true
		if current.inventory != nil {
			p.queue <- current.inventory
		}
		if current.node == nil {
			p.queue <- offline
		} else {
			p.queue <- online
		}
	}
	r.mu.Unlock()
	defer r.detach(device, current, p)
	ctx, cancel = context.WithCancel(req.Context())
	defer cancel()
	go p.write(ctx)
	for {
		kind, data, err = conn.Read(ctx)
		if err != nil {
			return
		}
		if kind != websocket.MessageText || !r.forward(device, current, p, data) {
			_ = conn.Close(websocket.StatusPolicyViolation, "Unsupported frame")
			return
		}
	}
}

func (p *peer) write(ctx context.Context) {
	defer p.conn.CloseNow()
	for {
		select {
		case <-ctx.Done():
			return
		case frame := <-p.queue:
			writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := p.conn.Write(writeCtx, websocket.MessageText, frame)
			cancel()
			if err != nil {
				return
			}
		}
	}
}
func (p *peer) enqueue(data []byte) {
	select {
	case p.queue <- data:
	default:
		_ = p.conn.CloseNow()
	}
}
func (current *room) broadcast(data []byte) {
	for p := range current.clients {
		p.enqueue(data)
	}
}

func (r *relay) detach(device string, current *room, p *peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rooms[device] != current {
		return
	}
	if current.node == p {
		current.node = nil
		current.inventory = nil
		current.broadcast(offline)
	}
	delete(current.clients, p)
	if current.node == nil && len(current.clients) == 0 {
		delete(r.rooms, device)
	}
}
func hasRequestID(ids []string, needle string) bool {
	for _, id := range ids {
		if id == needle {
			return true
		}
	}
	return false
}

func (r *relay) forward(device string, current *room, p *peer, data []byte) bool {
	var envelope struct {
		Type      string `json:"type"`
		SessionID string `json:"session_id"`
		RequestID string `json:"request_id"`
	}
	if json.Unmarshal(data, &envelope) != nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rooms[device] != current {
		return false
	}
	if p.role == "node" && current.node == p {
		switch envelope.Type {
		case "inventory":
			if len(data) > 8000 {
				return false
			}
			current.inventory = data
		case "file_result", "manager_result":
			if !deviceID.MatchString(envelope.RequestID) {
				return false
			}
			for client := range current.clients {
				for i, id := range client.fileRequestIDs {
					if id == envelope.RequestID {
						client.fileRequestIDs = append(client.fileRequestIDs[:i], client.fileRequestIDs[i+1:]...)
						client.enqueue(data)
						break
					}
				}
			}
			return true
		case "session_screen":
			if !deviceID.MatchString(envelope.SessionID) {
				return false
			}
			for client := range current.clients {
				if client.screenSession == envelope.SessionID {
					client.screenSession = ""
					client.enqueue(data)
				}
			}
			return true
		case "session_state":
		default:
			return false
		}
		current.broadcast(data)
		return true
	}
	fileOperation := envelope.Type == "file_list" || envelope.Type == "file_read" || envelope.Type == "file_write" || envelope.Type == "task_run" || envelope.Type == "session_reply" || envelope.Type == "session_create" || envelope.Type == "session_message" || envelope.Type == "session_history" || envelope.Type == "session_stop" || envelope.Type == "manager_request" || envelope.Type == "manager_handshake"
	if p.role == "client" && current.clients[p] && (fileOperation || envelope.Type == "resume" || envelope.Type == "refresh_inventory") {
		if fileOperation {
			if !deviceID.MatchString(envelope.RequestID) {
				return false
			}
			if envelope.Type == "manager_request" {
				for client := range current.clients {
					if client != p && hasRequestID(client.fileRequestIDs, envelope.RequestID) {
						response, _ := json.Marshal(map[string]string{"type": "manager_result", "request_id": envelope.RequestID, "error": "duplicate"})
						p.enqueue(response)
						return true
					}
				}
			}
			if current.node == nil {
				responseType := "file_result"
				if envelope.Type == "manager_request" {
					responseType = "manager_result"
				}
				response, _ := json.Marshal(map[string]string{"type": responseType, "request_id": envelope.RequestID, "error": "unavailable"})
				p.enqueue(response)
				return true
			}
			for _, id := range p.fileRequestIDs {
				if id == envelope.RequestID {
					return false
				}
			}
			p.fileRequestIDs = append(p.fileRequestIDs, envelope.RequestID)
			if len(p.fileRequestIDs) > 12 {
				p.fileRequestIDs = p.fileRequestIDs[len(p.fileRequestIDs)-12:]
			}
		}
		if current.node != nil {
			if envelope.Type == "resume" {
				if !deviceID.MatchString(envelope.SessionID) {
					return false
				}
				p.screenSession = envelope.SessionID
			}
			current.node.enqueue(data)
		} else {
			p.enqueue(offline)
		}
		return true
	}
	return false
}
