package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"sahayiai/remote/manager"
	"sahayiai/remote/modelhub"
)

// Test harness: node packages/workers/scripts/test-manager-relay.mjs.
func TestManagerWorkerRoundTrip(t *testing.T) {
	base := os.Getenv("SAHAYI_TEST_MANAGER_WORKER")
	if base == "" {
		t.Skip("requires local Miniflare test harness")
	}
	origin, err := url.Parse(base)
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" || origin.User != nil || origin.Port() == "" {
		t.Fatal("loopback required")
	}
	owner := os.Getenv("SAHAYI_TEST_MANAGER_OWNER")
	if owner == "" {
		t.Fatal("missing test owner")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	key := strings.Repeat("3f", 32)
	cfg := nodeConfig{DeviceID: testManagerDevice, PairingKey: key, Managers: managerRegistry{}}
	path := filepath.Join(t.TempDir(), "sahayi", "models.json")
	store, err := modelhub.OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UpsertProfile(modelhub.Profile{ID: "test", Name: "工作区"}, true); err != nil {
		t.Fatal(err)
	}
	opts := managerOptions{modelConfig: path, allowModelSwitch: true}
	if err := opts.start(&cfg); err != nil {
		t.Fatal(err)
	}
	defer cfg.Managers.close()
	call := func(action string) manager.Result {
		t.Helper()
		r, err := manager.Call(ctx, base, owner, cfg.DeviceID, manager.Request{PairingKey: key, Action: action, ManagerID: "profiles", ProfileID: "test"})
		if err != nil || r.Error != "" {
			t.Fatalf("%s: %v %s", action, err, r.Error)
		}
		return r
	}
	if _, err := manager.Call(ctx, base, owner, cfg.DeviceID, manager.Request{Action: "manager.list", PairingKey: key}); !errors.Is(err, manager.ErrUnavailable) {
		t.Fatalf("offline: %v", err)
	}
	req, err := http.NewRequestWithContext(ctx, "POST", base+"/api/remote/v1/devices/"+cfg.DeviceID+"/connection-tickets", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+owner+"-node")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var ticket struct {
		Ticket string `json:"ticket"`
		Socket string `json:"socket_url"`
	}
	if resp.StatusCode != 201 || json.NewDecoder(resp.Body).Decode(&ticket) != nil || ticket.Socket != "ws://"+origin.Host+"/api/remote/v1/socket/"+cfg.DeviceID {
		t.Fatalf("ticket: %d", resp.StatusCode)
	}
	conn, _, err := websocket.Dial(ctx, ticket.Socket, &websocket.DialOptions{Subprotocols: []string{manager.Protocol}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	if err := wsjson.Write(ctx, conn, map[string]any{"type": "auth", "ticket": ticket.Ticket, "version": 1}); err != nil {
		t.Fatal(err)
	}
	var ready struct{ Type string }
	if err := wsjson.Read(ctx, conn, &ready); err != nil || ready.Type != "ready" {
		t.Fatalf("handshake: %v", err)
	}
	done := make(chan struct{})
	go func() { defer close(done); _ = receiveFrames(ctx, conn, cfg) }()
	defer func() { cancel(); <-done }()
	if got := call("manager.list"); len(got.Managers) != 1 || got.Managers[0].ID != "profiles" {
		t.Fatal("wrong registry")
	}
	if got := call("model.switch"); len(got.Models) != 1 || !got.Models[0].Active {
		t.Fatal("profile switch failed")
	}
	if got := call("model.list"); len(got.Models) != 1 || got.Models[0].Name != "工作区" || !got.Models[0].Active {
		t.Fatal("profile not active after reconnect")
	}
	if err := store.UpsertProfile(modelhub.Profile{ID: "second", Name: "备用"}, true); err != nil {
		t.Fatal(err)
	}
	if err := store.Switch("second", true); err != nil {
		t.Fatal(err)
	}
	if _, active, err := store.Config(); err != nil || active != "second" {
		t.Fatal("fixture profile not selected")
	}
	ui := exec.CommandContext(ctx, "go", "test", "-count=1", "-run", "^TestModelHubWorkerUI$", "-v", ".")
	ui.Dir = filepath.Join("..", "..", "..", "..", "apps", "console-nsgo")
	ui.Env = append(os.Environ(), "SAHAYI_TEST_UI_DEVICE="+cfg.DeviceID, "SAHAYI_TEST_UI_PAIRING="+key)
	ui.Stdout, ui.Stderr = os.Stdout, os.Stderr
	if err := ui.Run(); err != nil {
		t.Fatal(err)
	}
	if _, active, err := store.Config(); err != nil || active != "test" {
		t.Fatal("UI switch not persisted")
	}
}
