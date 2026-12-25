package main

import (
	"context"
	"encoding/json"
	"flag"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"sahayiai/remote/internal/relay"
	"sahayiai/remote/manager"
)

const testManagerDevice = "badfe3dd-7abe-4907-9e45-157268c6677a"

// Only the account lookup is a test double. Ticket issuance, WebSocket upgrade,
// routing, node dispatch, and manager.Call are the production implementations.
func managerServer(t *testing.T, cfg nodeConfig) string {
	t.Helper()
	center := relay.NewCenter()
	mux := http.NewServeMux()
	mux.Handle("GET /api/remote/v1/socket/{device}", center)
	mux.HandleFunc("POST /api/remote/v1/devices/{device}/connection-tickets", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-owner" || r.PathValue("device") != testManagerDevice {
			http.Error(w, "unauthorized", 401)
			return
		}
		ticket, status := center.Issue(testManagerDevice, "client")
		ticket.SocketURL = "ws://" + r.Host + "/api/remote/v1/socket/" + testManagerDevice
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(ticket)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	ticket, status := center.Issue(testManagerDevice, "node")
	if status != 201 {
		t.Fatal(status)
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/remote/v1/socket/"+testManagerDevice, &websocket.DialOptions{Subprotocols: []string{manager.Protocol}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	if err := wsjson.Write(ctx, conn, map[string]any{"type": "auth", "version": 1, "ticket": ticket.Ticket}); err != nil {
		t.Fatal(err)
	}
	var ready struct{ Type string }
	if err := wsjson.Read(ctx, conn, &ready); err != nil || ready.Type != "ready" {
		t.Fatalf("node not ready: %s %v", ready.Type, err)
	}
	cfg.DeviceID = testManagerDevice
	done := make(chan struct{})
	go func() { defer close(done); _ = receiveFrames(ctx, conn, cfg) }()
	t.Cleanup(func() { cancel(); <-done })
	return srv.URL
}

func TestManagerRoundTrip(t *testing.T) {
	key := strings.Repeat("a", 64)
	srv := managerServer(t, nodeConfig{PairingKey: key})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	got, err := manager.Call(ctx, srv, "test-owner", testManagerDevice, manager.Request{Action: "manager.list", PairingKey: key})
	if err != nil || got.Error != "" || got.ID == "" || len(got.Managers) != 0 {
		t.Fatalf("manager.list error=%v result=%+v", err, got)
	}
	if _, err := manager.Call(ctx, srv, "test-owner", testManagerDevice, manager.Request{Action: "manager.list", PairingKey: strings.Repeat("b", 64)}); err == nil {
		t.Fatal("wrong pairing key accepted")
	}
}

func TestManagerRegistryKettuRoundTrip(t *testing.T) {
	key := strings.Repeat("c", 64)
	t.Setenv("SAHAYI_MANAGER_PAIRING_KEY", key)
	f := flag.NewFlagSet("serve", flag.ContinueOnError)
	o := managerFlags(f)
	args := []string{"--manager-pairing-key-file", "env:SAHAYI_MANAGER_PAIRING_KEY"}
	var listeners []net.Listener
	endpoints := map[string]string{}
	for _, name := range []string{"a", "b"} {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		listeners = append(listeners, l)
		variable := "SAHAYI_KETTU_SECRET_" + strings.ToUpper(name)
		t.Setenv(variable, strings.Repeat(name, 64))
		args = append(args, "--manager", name+",kettu,"+strconv.Itoa(l.Addr().(*net.TCPAddr).Port)+",env:"+variable)
		endpoints[name] = "ws://" + l.Addr().String() + kettuBridgePath
	}
	for _, l := range listeners {
		_ = l.Close()
	}
	if err := f.Parse(args); err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{Managers: managerRegistry{}, AllowReplies: true, DeviceID: testManagerDevice}
	t.Cleanup(cfg.Managers.close)
	if err := o.configure(&cfg); err != nil {
		t.Fatal(err)
	}
	if err := o.start(&cfg); err != nil {
		t.Fatal(err)
	}
	if _, ok := os.LookupEnv("SAHAYI_MANAGER_PAIRING_KEY"); ok {
		t.Fatal("key inherited by children")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	plugin := func(instance, secret string) *websocket.Conn {
		c, _, err := websocket.Dial(ctx, endpoints[instance], &websocket.DialOptions{Subprotocols: []string{kettuBridgeSubprotocol}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.CloseNow() })
		if err = wsjson.Write(ctx, c, kettuHello{Type: "hello", Version: 1, Secret: strings.Repeat(secret, 64), Capabilities: []string{"session.list", "session.start", "session.send"}}); err != nil {
			t.Fatal(err)
		}
		var ready struct{ Type string }
		err = wsjson.Read(ctx, c, &ready)
		if instance != secret {
			if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
				t.Fatalf("expected wrong instance rejection, got %v", err)
			}
			return nil
		}
		if err != nil || ready.Type != "ready" {
			t.Fatal("plugin not ready", err)
		}
		return c
	}
	plugin("a", "b")
	a, b := plugin("a", "a"), plugin("b", "b")
	srv := managerServer(t, cfg)
	call := func(req manager.Request) manager.Result {
		req.PairingKey = key
		got, err := manager.Call(ctx, srv, "test-owner", testManagerDevice, req)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	list := call(manager.Request{Action: "manager.list"})
	if len(list.Managers) != 2 || list.Managers[0].ID != "a" || list.Managers[1].ID != "b" || list.Managers[1].Status != "online" {
		t.Fatalf("list: %+v", list)
	}
	if got := call(manager.Request{Action: "session.list", ManagerID: "unknown"}); got.Error != "not_found" {
		t.Fatal(got)
	}
	for _, req := range []manager.Request{{ManagerID: "b", Action: "session.list"}, {ManagerID: "a", Action: "session.start", Mode: "always_ask"}, {ManagerID: "b", Action: "session.send", SessionID: "same", Text: "hello"}} {
		c := b
		if req.ManagerID == "a" {
			c = a
		}
		done := make(chan error, 1)
		go func() {
			var p kettuRequest
			err := wsjson.Read(ctx, c, &p)
			if err == nil && (p.Action != req.Action || p.SessionID != req.SessionID || p.Text != req.Text) {
				t.Errorf("unexpected plugin payload: %+v", p)
			}
			if err == nil {
				err = wsjson.Write(ctx, c, kettuResult{Type: "result", ID: p.ID, SessionID: req.ManagerID, Sessions: []manager.Session{{ID: "same"}}})
			}
			done <- err
		}()
		got := call(req)
		if err := <-done; err != nil || got.Error != "" || got.SessionID != req.ManagerID || len(got.Sessions) != 1 {
			t.Fatalf("wrong instance response: %+v %v", got, err)
		}
	}
	cfg.AllowReplies = false
	if got := cfg.Managers.dispatch(ctx, manager.Request{Action: "session.send", ManagerID: "a", SessionID: "same", Text: "x"}, false); got.Error != "permission_denied" {
		t.Fatal(got)
	}
	channel := managerChannel{}
	request := func(payload string, timeout time.Duration) manager.Result {
		id := stableID(localRequestID())
		priv, pub, err := manager.NewHandshake()
		if err != nil {
			t.Fatal(err)
		}
		handshake := channel.handle(ctx, cfg, fileRequest{Type: "manager_handshake", RequestID: id, ClientPub: pub})
		cipher, err := manager.DeriveSession(priv, handshake["node_pub"], cfg.DeviceID, id, key)
		if err != nil {
			t.Fatal(err)
		}
		nonce, sealed, err := cipher.Seal("request", []byte(payload))
		if err != nil {
			t.Fatal(err)
		}
		frame := fileRequest{Type: "manager_request", RequestID: id, Nonce: nonce, Ciphertext: sealed}
		work, stop := context.WithTimeout(ctx, timeout)
		defer stop()
		out := channel.handle(work, cfg, frame)
		if channel.handle(ctx, cfg, frame)["error"] != "expired" {
			t.Fatal("request replay accepted")
		}
		data, err := cipher.Open("result", out["nonce"], out["ciphertext"])
		if err != nil {
			t.Fatal(err)
		}
		var result manager.Result
		if json.Unmarshal(data, &result) != nil || result.ID != id {
			t.Fatal("uncorrelated result")
		}
		return result
	}
	if got := request(`{"action":"manager.list","secret":"not-allowed"}`, time.Second); got.Error != "invalid_request" {
		t.Fatal(got)
	}
	if got := request(`{"action":"session.list","manager_id":"a"}`, 100*time.Millisecond); got.Error != "timeout" {
		t.Fatal(got)
	}
	bridge := cfg.Managers["a"].adapter.(*kettuBridge)
	bridge.mu.Lock()
	defer bridge.mu.Unlock()
	if len(bridge.wait) != 0 {
		t.Fatal("leaked timeout waiter")
	}
}

func TestManagerChannelRequiresPairingAndExpiresHandshake(t *testing.T) {
	channel := managerChannel{}
	cfg := nodeConfig{DeviceID: testManagerDevice}
	_, pub, err := manager.NewHandshake()
	if err != nil {
		t.Fatal(err)
	}
	frame := fileRequest{Type: "manager_handshake", RequestID: stableID("channel"), ClientPub: pub}
	if channel.handle(t.Context(), cfg, frame)["error"] != "unauthorized" {
		t.Fatal("implicit trust")
	}
	cfg.PairingKey = strings.Repeat("b", 64)
	if channel.handle(t.Context(), cfg, frame)["node_pub"] == "" {
		t.Fatal("no handshake")
	}
	if channel.handle(t.Context(), cfg, frame)["error"] != "duplicate" {
		t.Fatal("duplicate handshake")
	}
	e := channel[frame.RequestID]
	e.expires = time.Now().Add(-time.Second)
	channel[frame.RequestID] = e
	frame.Type = "manager_request"
	if channel.handle(t.Context(), cfg, frame)["error"] != "expired" || len(channel) != 0 {
		t.Fatal("stale handshake")
	}
}

func TestManagerExternalRegistration(t *testing.T) {
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	f := flag.NewFlagSet("serve", flag.ContinueOnError)
	o := managerFlags(f)
	if err = f.Parse([]string{"--ovis-cli", binary, "--orca-cli", binary}); err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{Managers: managerRegistry{}, DeviceID: testManagerDevice}
	if o.start(&cfg) == nil {
		t.Fatal("unbound CLI allowed")
	}
	cfg.Workspaces = []string{t.TempDir()}
	if err = o.start(&cfg); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"ovis", "orca"} {
		i := cfg.Managers[id]
		if i.provider != id || containsCapability(i.adapter.Capabilities(), "session.send") {
			t.Fatalf("wrong read-only capabilities for %s", id)
		}
		if err := cfg.Managers.register(id, id, i.adapter); err == nil {
			t.Fatal("duplicate instance accepted")
		}
	}
	if err := o.add("bad/id,kettu,9761,env:SAHAYI_KETTU_SECRET"); err == nil {
		t.Fatal("invalid ID accepted")
	}
}

func TestManagerTrustRelayRequiresExplicitHTTPS(t *testing.T) {
	t.Setenv("SAHAYI_MANAGER_PAIRING_KEY", "")
	cfg := nodeConfig{Server: "http://localhost"}
	o := managerOptions{}
	if o.configure(&cfg) == nil {
		t.Fatal("implicit trust")
	}
	o.trustRelay = true
	if o.configure(&cfg) == nil {
		t.Fatal("non-TLS cloud mode")
	}
	cfg.Server = "https://example.test"
	if err := o.configure(&cfg); err != nil || !cfg.TrustRelay || cfg.AllowLegacy {
		t.Fatal(err)
	}
}
