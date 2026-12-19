package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChatStoreRestartAndIsolation(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "store")
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{DeviceID: "node-A", Server: "https://example.invalid", Token: strings.Repeat("1", 64), Workspaces: []string{root}}
	open := func(cfg nodeConfig, authorized bool) *chatManager {
		m := newChatManager()
		if authorized {
			m.programs["claude-code"] = "fixture"
		}
		if err := m.openStore(dir, cfg); err != nil {
			t.Fatal(err)
		}
		return m
	}
	request := fileRequest{Type: "session_create", RequestID: stableID("create"), WorkspaceID: stableID(cfg.DeviceID + "/" + root), RuntimeID: stableID(cfg.DeviceID + "/claude-code")}
	send := func(m *chatManager) map[string]any {
		r, f := m.prepare(t.Context(), cfg, request)
		if f != nil {
			return f()
		}
		return r
	}
	first := open(cfg, true)
	if err := newChatManager().openStore(dir, cfg); err == nil {
		t.Fatal("two writers accepted")
	}
	request.SessionID = send(first)["session_id"].(string)
	up := stableID("upstream")
	first.run = func(_ context.Context, _, _, _ string, _ []chatMessage, old string) (string, string, error) {
		if old != "" {
			t.Fatal(old)
		}
		return "secret-answer", up, nil
	}
	request.Type = "session_message"
	request.Text = "secret-question"
	request.RequestID = stableID("turn")
	if got := send(first); got["text"] != "secret-answer" {
		t.Fatal(got)
	}
	data, err := os.ReadFile(first.store.path)
	if err != nil || bytes.Contains(data, []byte("secret-")) {
		t.Fatal("unencrypted snapshot", err)
	}
	first.closeStore()
	second := open(cfg, true)
	request.Type = "session_history"
	if got := send(second); len(got["messages"].([]chatMessage)) != 2 {
		t.Fatal(got)
	}
	request.Type = "session_message"
	request.RequestID = stableID("second turn")
	second.run = func(_ context.Context, _, _, _ string, h []chatMessage, id string) (string, string, error) {
		if id != up || len(h) != 3 {
			t.Fatal("lost upstream binding or history")
		}
		return "answer2", id, nil
	}
	if got := send(second); got["text"] != "answer2" {
		t.Fatal(got)
	}
	request.RequestID = stableID("interrupted turn")
	_, pending := second.prepare(t.Context(), cfg, request)
	if pending == nil {
		t.Fatal("missing reservation")
	}
	second.closeStore()
	third := open(cfg, true)
	if got := send(third); got["error"] != "result_unknown" {
		t.Fatal(got)
	}
	request.Type = "session_history"
	got := send(third)
	messages := got["messages"].([]chatMessage)
	if got["state"] != "waiting_for_user" || messages[len(messages)-1].Text != interruptedMessage {
		t.Fatal(got)
	}
	third.closeStore()
	bad := cfg
	bad.Token = strings.Repeat("0", 64)
	if err := newChatManager().openStore(dir, bad); err == nil {
		t.Fatal("wrong pairing key opened store")
	}
	other := cfg
	other.DeviceID = "node-B"
	separate := open(other, true)
	if len(separate.sessions) != 0 {
		t.Fatal("cross-node leak")
	}
	separate.closeStore()
	revoked := open(cfg, false)
	if len(revoked.sessions) != 0 {
		t.Fatal("revoked runtime visible")
	}
	revoked.closeStore()
	again := open(cfg, true)
	if len(again.sessions) != 0 {
		t.Fatal("revoked history resurrected")
	}
	request.Type = "session_create"
	request.SessionID = ""
	_ = send(again)
	again.closeStore()
	cfg.Workspaces = nil
	withoutDir := open(cfg, true)
	defer withoutDir.closeStore()
	if len(withoutDir.sessions) != 0 {
		t.Fatal("revoked workspace visible")
	}
}
