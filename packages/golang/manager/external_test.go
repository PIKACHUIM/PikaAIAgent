package manager

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestExternalFixture(t *testing.T) {
	if os.Getenv("SAHAYI_EXTERNAL_FIXTURE") != "1" {
		return
	}
	payload := map[string]any{}
	if raw := os.Getenv("SAHAYI_EXTERNAL_FIXTURE_JSON"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &payload)
	}
	_ = json.NewEncoder(os.Stdout).Encode(payload)
	os.Exit(0)
}

func TestNewExternalValidatesScopeAndBinary(t *testing.T) {
	workspace := t.TempDir()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewExternal("unknown", binary, workspace, false); err == nil || err.Error() != "unsupported_provider" {
		t.Fatalf("unexpected provider validation: %v", err)
	}
	if _, err := NewExternal("ovis", "relative", workspace, false); err == nil || err.Error() != "invalid_binary" {
		t.Fatalf("unexpected binary validation: %v", err)
	}
	if _, err := NewExternal("ovis", binary, filepath.Join(workspace, "missing"), false); err == nil || err.Error() != "workspace_unavailable" {
		t.Fatalf("unexpected workspace validation: %v", err)
	}
}

func TestExternalOvisSessionLifecycleAndScope(t *testing.T) {
	workspace := t.TempDir()
	adapter := fixtureExternal(t, "ovis", workspace, false)
	if got, want := adapter.Capabilities(), []string{"session.list", "session.read"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("capabilities = %#v, want %#v", got, want)
	}
	result := adapter.Execute(context.Background(), Request{Action: "session.list"})
	if result.Error != "" || len(result.Sessions) != 1 || result.Sessions[0].ID != "p1" || result.Sessions[0].State != "running" {
		t.Fatalf("session.list = %#v", result)
	}
	result = adapter.Execute(context.Background(), Request{Action: "session.read", SessionID: "p1"})
	if result.Error != "" || len(result.Messages) != 2 || result.Messages[1].Text != "world" {
		t.Fatalf("session.read = %#v", result)
	}
	outside := adapter.Execute(context.Background(), Request{Action: "session.read", SessionID: "p1", Workspace: filepath.Join(workspace, "..")})
	if outside.Error != "permission_denied" {
		t.Fatalf("outside workspace = %#v, want permission_denied", outside)
	}
	if unsupported := adapter.Execute(context.Background(), Request{Action: "session.stop", SessionID: "p1"}); unsupported.Error != "unsupported" {
		t.Fatalf("session.stop = %#v, want unsupported", unsupported)
	}
}

func TestExternalWritableSendUsesDocumentedTarget(t *testing.T) {
	workspace := t.TempDir()
	adapter := fixtureExternal(t, "ovis", workspace, true)
	if got, want := adapter.Capabilities(), []string{"session.list", "session.read", "session.send"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("capabilities = %#v, want %#v", got, want)
	}
	result := adapter.Execute(context.Background(), Request{Action: "session.send", SessionID: "p1", Text: "hello"})
	if result.Error != "" || result.SessionID != "p1" {
		t.Fatalf("session.send = %#v", result)
	}
}

func TestExternalOrcaSessionLifecycle(t *testing.T) {
	workspace := t.TempDir()
	adapter := fixtureExternal(t, "orca", workspace, false)
	result := adapter.Execute(context.Background(), Request{Action: "session.list"})
	if result.Error != "" || len(result.Sessions) != 1 || result.Sessions[0].ID != "s1" {
		t.Fatalf("orca session.list = %#v", result)
	}
	result = adapter.Execute(context.Background(), Request{Action: "session.read", SessionID: "s1"})
	if result.Error != "" || len(result.Messages) != 2 || result.Messages[0].Role != "user" {
		t.Fatalf("orca session.read = %#v", result)
	}
	if got := adapter.Execute(context.Background(), Request{Action: "session.send", SessionID: "s1", Text: "hello"}); got.Error != "unsupported" {
		t.Fatalf("orca read-only send = %#v, want unsupported", got)
	}
}

func fixtureExternal(t *testing.T, provider, workspace string, writable bool) Adapter {
	t.Helper()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("SAHAYI_EXTERNAL_FIXTURE", "1")
	t.Setenv("SAHAYI_EXTERNAL_FIXTURE_JSON", mustJSONFixture(t, map[string]any{
		"workspaces": []any{map[string]any{"workspace_id": "w1", "worktree": map[string]any{"checkout_path": workspace}}},
		"sessions":   []any{map[string]any{"paneId": "p1", "workspaceId": "w1", "agent": "codex", "label": "Review", "status": "working", "target": map[string]any{"machineId": "local", "paneId": "p1", "binding": "opaque"}}, map[string]any{"orcaSessionId": "s1", "worktreeId": "wt1", "agent": "codex", "title": "Review", "state": "working", "kind": "chat"}},
		"worktrees":  []any{map[string]any{"id": "wt1", "git": map[string]any{"path": workspace}}},
		"agents":     []any{map[string]any{"orcaSessionId": "s1", "worktreeId": "wt1", "agent": "codex", "title": "Review", "state": "working", "kind": "chat"}},
		"turns":      []any{map[string]any{"role": "user", "parts": []any{map[string]any{"kind": "text", "text": "hello"}}}, map[string]any{"role": "assistant", "parts": []any{map[string]any{"kind": "text", "text": "world"}}}},
		"entries":    []any{map[string]any{"kind": "message", "role": "user", "text": "hello"}, map[string]any{"kind": "message", "role": "assistant", "text": "world"}},
	}))
	adapter, err := NewExternal(provider, binary, workspace, writable)
	if err != nil {
		t.Fatal(err)
	}
	adapter.(*externalAdapter).prefixArgs = []string{"-test.run=^TestExternalFixture$"}
	return adapter
}

func mustJSONFixture(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
