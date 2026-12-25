package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sahayiai/remote/manager"
	"sahayiai/remote/modelhub"
	"strings"
	"testing"
	"time"
)

func testModelConfigPath(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "sahayi", "models.json")
}

func TestManagerModelsRoundTrip(t *testing.T) {
	path := testModelConfigPath(t)
	store, err := modelhub.OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"work", "personal"} {
		if err := store.UpsertProfile(modelhub.Profile{ID: id, Name: id, Providers: []modelhub.ProviderConfig{{ID: "private", Name: "local", SecretRef: "vault://test/never-return"}}}, true); err != nil {
			t.Fatal(err)
		}
	}
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/hello":
			_ = json.NewEncoder(w).Encode(modelhub.GatewayInfo{Name: "magpie"})
		case "/v1/models":
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []modelhub.Model{{ID: "provider/test", DisplayName: "Local"}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	key := strings.Repeat("d1", 32)
	cfg := nodeConfig{DeviceID: testManagerDevice, PairingKey: key, Managers: managerRegistry{}}
	opts := managerOptions{modelConfig: path, allowModelSwitch: true, magpieURL: gateway.URL}
	if err := opts.registerModels(&cfg); err != nil {
		t.Fatal(err)
	}
	srv := managerServer(t, cfg)
	call := func(req manager.Request) manager.Result {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		req.PairingKey = key
		got, err := manager.Call(ctx, srv, "test-owner", testManagerDevice, req)
		if err != nil || got.ID == "" {
			t.Fatalf("%s: %v", req.Action, err)
		}
		data, _ := json.Marshal(got)
		if strings.Contains(string(data), "vault://") || strings.Contains(string(data), key) {
			t.Fatal("private data in response")
		}
		return got
	}
	if got := call(manager.Request{Action: "manager.list"}); len(got.Managers) != 2 {
		t.Fatalf("discovery: %+v", got)
	}
	if got := call(manager.Request{Action: "model.list", ManagerID: "magpie"}); len(got.Models) != 1 || got.Models[0].ID != "provider/test" {
		t.Fatalf("gateway: %+v", got)
	}
	if got := call(manager.Request{Action: "model.list", ManagerID: "profiles"}); len(got.Models) != 2 {
		t.Fatalf("profiles: %+v", got)
	}
	change := manager.Request{Action: "model.switch", ManagerID: "profiles", ProfileID: "work", Mode: "plan"}
	if got := call(change); got.Error == "" {
		t.Fatal("plan mode wrote profile")
	}
	change.Mode = "always_ask"
	change.PairingKey = strings.Repeat("e2", 32)
	if _, err := manager.Call(t.Context(), srv, "test-owner", testManagerDevice, change); !errors.Is(err, manager.ErrUnauthorized) {
		t.Fatalf("wrong key: %v", err)
	}
	if _, active, err := store.Config(); err != nil || active == "work" {
		t.Fatal("unauthorized write")
	}
	if got := call(change); got.Error != "" {
		t.Fatal(got.Error)
	}
	if _, active, err := store.Config(); err != nil || active != "work" {
		t.Fatal("profile not persisted")
	}
	if got := call(manager.Request{Action: "model.list", ManagerID: "profiles"}); len(got.Models) != 2 || !got.Models[1].Active {
		t.Fatalf("reconnect: %+v", got)
	}
}
