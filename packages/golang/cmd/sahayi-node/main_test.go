package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"sahayiai/remote/internal/relay"
)

func TestPresetTask(t *testing.T) {
	if len(os.Args) > 1 && os.Args[len(os.Args)-1] == "sahayi-task-fixture" {
		os.Stdout.WriteString("preset output")
		os.Exit(0)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{DeviceID: "fixture", Workspaces: []string{root}, Task: []string{exe, "-test.run=^TestPresetTask$", "--", "sahayi-task-fixture"}}
	request := fileRequest{WorkspaceID: stableID(cfg.DeviceID + "/" + root)}
	result := workspaceTask(t.Context(), cfg, request)
	if result["exit_code"] != 0 || result["text"] != "preset output" {
		t.Fatalf("unexpected task result: %v", result)
	}
	request.WorkspaceID = "unauthorized"
	if result := workspaceTask(t.Context(), cfg, request); result["error"] != "invalid_path" {
		t.Fatalf("unexpected authorization result: %v", result)
	}
}

func TestNodeServesWorkspaceThroughRelay(t *testing.T) {
	const device = "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f"
	bridge := relay.NewCenter()
	mux := http.NewServeMux()
	mux.Handle("GET /api/remote/v1/socket/{device}", bridge)
	mux.HandleFunc("POST /api/remote/v1/devices/{device}/connection-tickets", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-node" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		ticket, status := bridge.Issue(device, "node")
		ticket.SocketURL = "ws://" + r.Host + "/api/remote/v1/socket/" + device
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(ticket)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "example.txt"), []byte("from node"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		finished <- runSocket(ctx, nodeConfig{Server: server.URL, DeviceID: device, Token: "test-node", TrustRelay: true, AllowLegacy: true, Workspaces: []string{root}, Task: []string{exe, "-test.run=^TestPresetTask$", "--", "sahayi-task-fixture"}})
	}()
	defer func() { cancel(); <-finished }()
	ticket, status := bridge.Issue(device, "client")
	if status != http.StatusCreated {
		t.Fatalf("ticket status %d", status)
	}
	socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/api/remote/v1/socket/"+device, &websocket.DialOptions{Subprotocols: []string{"sahayi-remote-v1"}})
	if err != nil {
		t.Fatal(err)
	}
	defer socket.CloseNow()
	if err := wsjson.Write(ctx, socket, map[string]any{"type": "auth", "version": 1, "ticket": ticket.Ticket}); err != nil {
		t.Fatal(err)
	}
	for {
		var frame struct {
			Type       string          `json:"type"`
			Workspaces []workspaceInfo `json:"workspaces"`
		}
		if err := wsjson.Read(ctx, socket, &frame); err != nil {
			t.Fatal(err)
		}
		if frame.Type == "inventory" {
			if len(frame.Workspaces) != 1 || frame.Workspaces[0].Writable || !frame.Workspaces[0].TaskAvailable {
				t.Fatalf("unexpected workspaces: %+v", frame.Workspaces)
			}
			if err := wsjson.Write(ctx, socket, fileRequest{Type: "file_read", RequestID: device, WorkspaceID: frame.Workspaces[0].ID, Path: "example.txt"}); err != nil {
				t.Fatal(err)
			}
			break
		}
	}
	for {
		var frame map[string]any
		if err := wsjson.Read(ctx, socket, &frame); err != nil {
			t.Fatal(err)
		}
		if frame["type"] == "file_result" {
			if frame["text"] != "from node" || frame["request_id"] != device {
				t.Fatalf("unexpected file response: %v", frame)
			}
			break
		}
	}
	const taskID = "fcf77b59-a648-4071-a127-dccd34f6bec1"
	if err := wsjson.Write(ctx, socket, fileRequest{Type: "task_run", RequestID: taskID, WorkspaceID: stableID(device + "/" + root), Path: "."}); err != nil {
		t.Fatal(err)
	}
	var result map[string]any
	if err := wsjson.Read(ctx, socket, &result); err != nil {
		t.Fatal(err)
	}
	if result["request_id"] != taskID || result["exit_code"] != float64(0) || result["text"] != "preset output" {
		t.Fatalf("unexpected task response: %v", result)
	}
}

func TestSaveRegistration(t *testing.T) {
	dir := t.TempDir()
	var result registration
	result.Device.ID = "test-device"
	result.NodeToken = "test-node-credential"
	const server = "https://sahayi.example.com"
	if err := saveRegistration(dir, server, result); err != nil {
		t.Fatal(err)
	}
	contents, err := os.ReadFile(filepath.Join(dir, "registration.json"))
	if err != nil {
		t.Fatal(err)
	}
	var stored map[string]string
	if err := json.Unmarshal(contents, &stored); err != nil {
		t.Fatal(err)
	}
	if stored["device_id"] != result.Device.ID || stored["node_token"] != result.NodeToken || stored["server"] != server {
		t.Fatal("registration fields did not round-trip")
	}
}

func TestWorkspaceFileRejectsStaleWritesAndEscapes(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "example.txt")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := nodeConfig{DeviceID: "test-device", Workspaces: []string{root}}
	req := fileRequest{Type: "file_read", WorkspaceID: stableID(cfg.DeviceID + "/" + root), Path: "example.txt"}
	result := workspaceFile(cfg, req)
	if result["text"] != "original" {
		t.Fatalf("unexpected read result: %v", result)
	}
	req.Type, req.Text, req.Revision = "file_write", "new content", result["revision"].(string)
	if result := workspaceFile(cfg, req); result["error"] != "read_only" {
		t.Fatalf("expected default read-only access: %v", result)
	}
	cfg.AllowWrites = true
	if result := workspaceFile(cfg, req); result["error"] != nil {
		t.Fatalf("save failed: %v", result)
	}
	if result := workspaceFile(cfg, req); result["error"] != "conflict" {
		t.Fatalf("expected stale revision conflict: %v", result)
	}
	req.Type, req.Path = "file_read", "../example.txt"
	if result := workspaceFile(cfg, req); result["error"] != "invalid_path" {
		t.Fatalf("expected unauthorized path rejection: %v", result)
	}
}

func TestVisibleSessionsRespectsWorkspace(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	other := t.TempDir()
	inside := herdrTerminal{Address: "t1", Cwd: root, CreatedAt: 1, State: "live", Title: "Development"}
	inside.Status.State = "blocked"
	outside := herdrTerminal{Address: "t2", Cwd: other, CreatedAt: 2}
	remote := herdrTerminal{Address: "remote/t3", Cwd: root, CreatedAt: 3}
	_, sessions := visibleSessions("device", "core", []string{root}, []herdrTerminal{inside, outside, remote})
	if len(sessions) != 1 || sessions[0].address != "t1" || sessions[0].State != "waiting_for_user" {
		t.Fatalf("unexpected sessions: %+v", sessions)
	}
	inside.CreatedAt++
	_, next := visibleSessions("device", "core", []string{root}, []herdrTerminal{inside})
	if len(next) != 1 || next[0].SessionID == sessions[0].SessionID {
		t.Fatal("reused terminal address must not reuse the session ID")
	}
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0700); err != nil {
		t.Fatal(err)
	}
	inside.Cwd = nested
	workspaces, grouped := visibleSessions("device", "core", []string{root, nested, root}, []herdrTerminal{inside})
	if len(workspaces) != 2 || len(grouped) != 1 || grouped[0].WorkspaceID != workspaces[1].ID {
		t.Fatalf("expected the most specific authorized workspace, got %+v and %+v", workspaces, grouped)
	}
}
