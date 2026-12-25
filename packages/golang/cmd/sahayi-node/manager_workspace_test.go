package main

import (
	"context"
	"os"
	"path/filepath"
	"sahayiai/remote/manager"
	"strings"
	"sync"
	"testing"
)

func TestEncryptedWorkspaceAndAgent(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "a.txt")
	if err = os.WriteFile(target, []byte("原文"), 0600); err != nil {
		t.Fatal(err)
	}
	chats := newChatManager()
	chats.programs["codex"] = "fixture"
	chats.run = func(_ context.Context, driver, bin, workspace string, h []chatMessage, _ string) (string, string, error) {
		if workspace != root || driver != "codex" {
			t.Error("wrong runtime")
		}
		return "已读：" + h[len(h)-1].Text, "", nil
	}
	cfg := nodeConfig{PairingKey: strings.Repeat("2b", 32), DeviceID: testManagerDevice, Managers: managerRegistry{}, Chats: chats, AllowReplies: true, AllowWrites: true, Workspaces: []string{root}, ManagerContext: t.Context(), ManagerTurns: new(sync.WaitGroup)}
	opts := managerOptions{}
	if err := opts.start(&cfg); err != nil {
		t.Fatal(err)
	}
	base := managerServer(t, cfg)
	call := func(req manager.Request) manager.Result {
		t.Helper()
		req.PairingKey = cfg.PairingKey
		result, err := manager.Call(t.Context(), base, "test-owner", testManagerDevice, req)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	list := call(manager.Request{Action: "manager.list"})
	if len(list.Managers) != 2 {
		t.Fatal(list.Managers)
	}
	chatID, filesID := list.Managers[0].ID, list.Managers[1].ID
	if result := call(manager.Request{ManagerID: filesID, Action: "file.list", Path: "."}); len(result.Entries) != 1 || result.Entries[0].Name != "a.txt" {
		t.Fatal(result)
	}
	read := call(manager.Request{ManagerID: filesID, Action: "file.read", Path: "a.txt"})
	if read.Text != "原文" || read.Revision == "" {
		t.Fatal(read)
	}
	write := manager.Request{ManagerID: filesID, Action: "file.write", Path: "a.txt", Text: "changed", Revision: read.Revision, Mode: "always_ask"}
	if result := call(write); result.Error != "" || result.Revision == read.Revision {
		t.Fatal(result)
	}
	if result := call(write); result.Error != "conflict" {
		t.Fatal("stale revision", result)
	}
	if result := call(manager.Request{ManagerID: filesID, Action: "file.read", Path: "../outside"}); result.Error != "invalid_path" {
		t.Fatal(result)
	}
	session := call(manager.Request{ManagerID: chatID, Action: "session.start", Text: "测试"})
	if session.SessionID == "" {
		t.Fatal(session)
	}
	cfg.ManagerTurns.Wait()
	answer := call(manager.Request{ManagerID: chatID, Action: "session.read", SessionID: session.SessionID})
	if len(answer.Messages) != 2 || answer.Messages[1].Text != "已读：测试" {
		t.Fatal(answer)
	}
	if result := call(manager.Request{ManagerID: chatID, Action: "session.stop", SessionID: session.SessionID}); result.Error != "" {
		t.Fatal(result)
	}
	if result := call(manager.Request{ManagerID: chatID, Action: "session.list"}); len(result.Sessions) != 1 || result.Sessions[0].State != "exited" {
		t.Fatal(result)
	}
}
