package relay

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestRelayTicketsPresenceAndRevocation(t *testing.T) {
	const secret = "test-secret-that-is-only-used-in-tests"
	const device = "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f"
	server := httptest.NewServer(newRelay(secret).routes())
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	controlURL := server.URL + "/internal/remote/v1/" + device
	control := func(method, body string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, controlURL, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+secret)
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	issue := func(role string) string {
		t.Helper()
		res := control(http.MethodPost, `{"role":"`+role+`"}`)
		defer res.Body.Close()
		if res.StatusCode != http.StatusCreated {
			t.Fatalf("issue status = %d", res.StatusCode)
		}
		var issued struct {
			Ticket string `json:"ticket"`
		}
		if err := json.NewDecoder(res.Body).Decode(&issued); err != nil {
			t.Fatal(err)
		}
		return issued.Ticket
	}
	connect := func(ticket string) *websocket.Conn {
		t.Helper()
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/api/remote/v1/socket/"+device, &websocket.DialOptions{Subprotocols: []string{protocol}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.CloseNow() })
		if err := wsjson.Write(ctx, conn, map[string]any{"type": "auth", "version": 1, "ticket": ticket}); err != nil {
			t.Fatal(err)
		}
		return conn
	}
	read := func(conn *websocket.Conn, kind string) map[string]any {
		t.Helper()
		var frame map[string]any
		if err := wsjson.Read(ctx, conn, &frame); err != nil {
			t.Fatal(err)
		}
		if frame["type"] != kind {
			t.Fatalf("got %v, want %s", frame, kind)
		}
		return frame
	}

	nodeTicket := issue("node")
	node := connect(nodeTicket)
	read(node, "ready")
	client := connect(issue("client"))
	read(client, "ready")
	if read(client, "presence")["online"] != true {
		t.Fatal("expected online device")
	}
	if err := node.Write(ctx, websocket.MessageText, []byte(`{"type":"inventory","runtimes":[],"workspaces":[]}`)); err != nil {
		t.Fatal(err)
	}
	read(client, "inventory")
	observer := connect(issue("client"))
	read(observer, "ready")
	read(observer, "inventory")
	read(observer, "presence")
	if err := wsjson.Write(ctx, client, map[string]any{"type": "resume", "session_id": device, "after": 0}); err != nil {
		t.Fatal(err)
	}
	if read(node, "resume")["session_id"] != device {
		t.Fatal("resume routed to the wrong session")
	}
	if err := wsjson.Write(ctx, node, map[string]any{"type": "session_screen", "session_id": device, "available": true, "text": "snapshot"}); err != nil {
		t.Fatal(err)
	}
	if read(client, "session_screen")["text"] != "snapshot" {
		t.Fatal("session screen missing")
	}
	if err := node.Write(ctx, websocket.MessageText, []byte(`{"type":"inventory","runtimes":[],"workspaces":[]}`)); err != nil {
		t.Fatal(err)
	}
	read(observer, "inventory")
	read(client, "inventory")
	if err := wsjson.Write(ctx, client, map[string]any{"type": "file_read", "request_id": device, "workspace_id": device, "path": "sample.txt"}); err != nil {
		t.Fatal(err)
	}
	if read(node, "file_read")["path"] != "sample.txt" {
		t.Fatal("file request not forwarded")
	}
	if err := wsjson.Write(ctx, node, map[string]any{"type": "file_result", "request_id": device, "text": "hello"}); err != nil {
		t.Fatal(err)
	}
	if read(client, "file_result")["text"] != "hello" {
		t.Fatal("file response not forwarded")
	}
	if err := node.Write(ctx, websocket.MessageText, []byte(`{"type":"inventory","runtimes":[],"workspaces":[]}`)); err != nil {
		t.Fatal(err)
	}
	read(observer, "inventory")
	read(client, "inventory")
	duplicate := connect(nodeTicket)
	if _, _, err := duplicate.Read(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("consumed ticket accepted: %v", err)
	}
	res := control(http.MethodDelete, "")
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke status = %d", res.StatusCode)
	}
	if _, _, err := client.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatalf("connection must close upon revocation: %v", err)
	}
}
