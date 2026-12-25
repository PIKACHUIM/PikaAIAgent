package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"sahayiai/remote/manager"
)

// Only serve the locally registered root. Reuse the same os.Root and revision
// checks as the legacy endpoint without exposing any paths to the relay.
type workspaceAdapter struct {
	cfg      *nodeConfig
	root, id string
}

func (a *workspaceAdapter) DisplayName() string { return filepath.Base(a.root) }
func (a *workspaceAdapter) Capabilities() []string {
	c := []string{"file.list", "file.read"}
	if a.cfg.AllowWrites {
		c = append(c, "file.write")
	}
	return c
}
func (a *workspaceAdapter) Execute(ctx context.Context, r manager.Request) manager.Result {
	kind := map[string]string{"file.list": "file_list", "file.read": "file_read", "file.write": "file_write"}[r.Action]
	if kind == "" {
		return manager.Result{Error: "unsupported"}
	}
	if kind == "file_write" && (r.Mode != "accept_edits" && r.Mode != "always_ask" || r.Revision == "") {
		return manager.Result{Error: "permission_denied"}
	}
	root, err := filepath.EvalSymlinks(a.root)
	if ctx.Err() != nil || err != nil || root != a.root || r.Workspace != "" && r.Workspace != a.id {
		return manager.Result{Error: "unavailable"}
	}
	raw := workspaceFile(*a.cfg, fileRequest{WorkspaceID: a.id, Type: kind, Path: r.Path, Text: r.Text, Revision: r.Revision})
	data, err := json.Marshal(raw)
	var result manager.Result
	if err != nil || json.Unmarshal(data, &result) != nil {
		return manager.Result{Error: "invalid_result"}
	}
	return result
}
