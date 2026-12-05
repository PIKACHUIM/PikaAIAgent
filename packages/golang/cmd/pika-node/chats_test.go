package main

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedChatLifecycle(t *testing.T) {
	first, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	second, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{DeviceID: "test", Workspaces: []string{first, second}}
	m := newChatManager()
	request := fileRequest{Type: "session_create", RequestID: stableID("create"), WorkspaceID: stableID("test/" + first), RuntimeID: stableID("test/codex")}
	send := func(r fileRequest) map[string]any {
		res, finish := m.prepare(t.Context(), cfg, r)
		if finish != nil {
			return finish()
		}
		return res
	}
	if got := send(request); got["error"] != "unavailable" {
		t.Fatal(got)
	}
	m.programs["codex"] = "fixture"
	s := send(request)
	id, ok := s["session_id"].(string)
	if !ok {
		t.Fatal(s)
	}
	if got := send(request); got["session_id"] != id {
		t.Fatal(got)
	}
	other := request
	other.WorkspaceID = stableID("test/" + second)
	if got := send(other); got["session_id"] == id || got["error"] != nil {
		t.Fatal(got)
	}
	request.SessionID = id
	request.Type = "session_message"
	request.Text = "$(example)"
	request.RequestID = stableID("turn")
	m.run = func(_ context.Context, driver, path, dir string, h []chatMessage, _ string) (string, string, error) {
		if dir != first || driver != "codex" || len(h) != 1 || h[0].Text != "$(example)" {
			t.Fatal(driver, dir, h)
		}
		return "answer", "", nil
	}
	if got := send(request); got["text"] != "answer" {
		t.Fatal(got)
	}
	request.Type = "session_history"
	if got := send(request); len(got["messages"].([]chatMessage)) != 2 {
		t.Fatal(got)
	}
	other = request
	other.WorkspaceID = stableID("test/" + second)
	if got := send(other); got["error"] != "unavailable" {
		t.Fatal(got)
	}
	request.Type = "session_message"
	request.RequestID = stableID("turn2")
	m.run = func(ctx context.Context, _ string, _ string, _ string, _ []chatMessage, _ string) (string, string, error) {
		<-ctx.Done()
		return "", "", ctx.Err()
	}
	_, finish := m.prepare(t.Context(), cfg, request)
	if finish == nil {
		t.Fatal("not reserved")
	}
	if got := send(request); got["error"] != "busy" {
		t.Fatal(got)
	}
	request.Type = "session_stop"
	if got := send(request); got["state"] != "exited" {
		t.Fatal(got)
	}
	if got := finish(); got["error"] != "stopped" {
		t.Fatal(got)
	}
	rt := []runtimeInfo{{ID: request.RuntimeID, Driver: "codex"}}
	w := []workspaceInfo{{ID: request.WorkspaceID}}
	if list := m.inventory(rt, w); len(list) != 2 || rt[0].Status != "available" || len(w[0].RuntimeIDs) != 1 {
		t.Fatal(list, rt, w)
	}
}
func TestBuddyACPDenyToolsAndIsolateOutput(t *testing.T) {
	stream := `{"id":1,"result":{"protocolVersion":1}}
{"id":2,"result":{"sessionId":"s1","modes":{"availableModes":[{"id":"ask"}]}}}
{"id":3,"result":{}}
{"id":91,"method":"session/request_permission"}
{"id":92,"method":"fs/read_text_file"}
{"method":"session/update","params":{"sessionId":"s2","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"other"}}}}
{"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}
{"id":4,"result":{"stopReason":"end_turn"}}
`
	var out bytes.Buffer
	got, err := buddyConversation(&out, strings.NewReader(stream), "/repo", "message", nil)
	if err != nil || got != "ok" || !strings.Contains(out.String(), "cancelled") || !strings.Contains(out.String(), "-32601") {
		t.Fatal(got, err, out.String())
	}
	out.Reset()
	loadStream := strings.Replace(stream, `"protocolVersion":1`, `"protocolVersion":1,"agentCapabilities":{"loadSession":true}`, 1)
	saved := "s1"
	if reply, err := buddyConversation(&out, strings.NewReader(loadStream), "/repo", "next", &saved); err != nil || reply != "ok" || !strings.Contains(out.String(), `"session/load"`) {
		t.Fatal(reply, err, out.String())
	}
	out.Reset()
	if _, err := buddyConversation(&out, strings.NewReader(strings.Replace(stream, `"ask"`, `"craft"`, 1)), "/repo", "message", nil); err == nil || strings.Contains(out.String(), "session/prompt") {
		t.Fatal("failed to enforce ask mode")
	}
}
