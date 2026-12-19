package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// The test binary doubles as a read-only Codex fixture, observing the stdin of
// the real exec path. Return only tags, never instructions or conversation data.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "exec" && os.Getenv("SAHAYI_CONFIG_FIXTURE") == "1" {
		b, _ := io.ReadAll(os.Stdin)
		prefix, _, _ := strings.Cut(string(b), "Continue this conversation")
		for _, tag := range []string{"expert-one", "skill-one", "rule-one", "rule-two"} {
			if strings.Contains(prefix, tag) {
				fmt.Print(tag, " ")
			}
		}
		fmt.Print("received")
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func TestWorkspaceTurnRefreshRollbackRevocation(t *testing.T) {
	t.Setenv("SAHAYI_CONFIG_FIXTURE", "1")
	root, _ := filepath.EvalSymlinks(t.TempDir())
	other, _ := filepath.EvalSymlinks(t.TempDir())
	var mode atomic.Int32
	var reads atomic.Int32
	const v1 = "11111111-1111-4111-8111-111111111111"
	const v2 = "22222222-2222-4222-8222-222222222222"
	ws := stableID("device/" + root)
	center := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		if r.URL.Path != "/api/remote/v1/devices/device/workspaces/"+ws+"/config/current" || r.Header.Get("Authorization") != "Bearer test-node" {
			t.Error("scope mismatch")
			w.WriteHeader(403)
			return
		}
		switch mode.Load() {
		case 0:
			fmt.Fprintf(w, `{"version":{"id":%q,"resources":[{"kind":"expert","roles":[{"name":"E","prompt":"expert-one"}]},{"kind":"skill","content":"skill-one"},{"kind":"rule","content":"rule-one"}]}}`, v1)
		case 1:
			fmt.Fprintf(w, `{"version":{"id":%q,"resources":[{"kind":"rule","content":"rule-two"}]}}`, v2)
		default:
			w.WriteHeader(401)
		}
	}))
	defer center.Close()
	cfg := nodeConfig{Server: center.URL, DeviceID: "device", Token: "test-node", Workspaces: []string{root, other}, ConfigPolicy: workspacePolicy{root: {}}}
	m := newChatManager()
	m.programs["codex"], _ = os.Executable()
	seq := 0
	send := func(r fileRequest) map[string]any {
		seq++
		r.RequestID = stableID(fmt.Sprint(seq))
		res, fn := m.prepare(t.Context(), cfg, r)
		if fn != nil {
			return fn()
		}
		return res
	}
	makeSession := func(path string) fileRequest {
		r := fileRequest{Type: "session_create", WorkspaceID: stableID("device/" + path), RuntimeID: stableID("device/codex")}
		r.SessionID = send(r)["session_id"].(string)
		r.Type = "session_message"
		r.Text = "hello"
		return r
	}
	req := makeSession(root)
	isolated := makeSession(other)
	for _, step := range []struct {
		mode          int32
		version, text string
	}{{0, v1, "expert-one skill-one rule-one received"}, {1, v2, "rule-two received"}, {0, v1, "expert-one skill-one rule-one received"}} {
		mode.Store(step.mode)
		res := send(req)
		if res["text"] != step.text || res["config_version"] != step.version {
			t.Fatal(res)
		}
	}
	mode.Store(2)
	if got := send(req); got["error"] != "config_unavailable" {
		t.Fatal(got)
	}
	if got := send(isolated); got["text"] != "received" || reads.Load() != 4 {
		t.Fatal(got, reads.Load())
	}
	for _, p := range []string{root, other} {
		entries, _ := os.ReadDir(p)
		if len(entries) != 0 {
			t.Fatal("workspace modified")
		}
	}
}
func TestWorkspaceLocalMCPMapping(t *testing.T) {
	root, _ := filepath.EvalSymlinks(t.TempDir())
	dir := t.TempDir()
	path := filepath.Join(dir, "grants.json")
	const local = "http://127.0.0.1:9012/mcp"
	body, _ := json.Marshal(workspacePolicy{root: {"m": local}})
	if err := os.WriteFile(path, body, 0600); err != nil {
		t.Fatal(err)
	}
	policy, err := loadWorkspacePolicy(path, []string{root})
	if err != nil {
		t.Fatal(err)
	}
	center := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"version":{"id":"11111111-1111-4111-8111-111111111111","resources":[{"kind":"mcp","id":"m","name":"arbitrary"}]}}`)
	}))
	defer center.Close()
	cfg := nodeConfig{Server: center.URL}
	if _, err := currentTurnConfig(t.Context(), cfg, "ws", "workbuddy", nil); err == nil {
		t.Fatal("unmapped MCP accepted")
	}
	config, err := currentTurnConfig(t.Context(), cfg, "ws", "workbuddy", policy[root])
	if err != nil {
		t.Fatal(err)
	}
	stream := `{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true}}}}
{"id":2,"result":{"sessionId":"s","modes":{"availableModes":[{"id":"ask"}]}}}
{"id":3,"result":{}}
{"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}
{"id":4,"result":{}}
`
	var frames bytes.Buffer
	if _, err := buddyConversation(&frames, strings.NewReader(stream), root, "hello", nil, config.servers...); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(frames.String(), local) || strings.Contains(frames.String(), "arbitrary") {
		t.Fatal(frames.String())
	}
	if _, err := buddyConversation(io.Discard, strings.NewReader(strings.Replace(stream, `"http":true`, `"http":false`, 1)), root, "hello", nil, config.servers...); err == nil {
		t.Fatal("capability check skipped")
	}
}
