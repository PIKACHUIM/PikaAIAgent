package main

import (
	"context"
	"encoding/json"
	"errors"
	"sahayiai/remote/manager"
	"strings"
)

// Each adapter is bound locally to one authorized runtime and one canonical
// workspace. A remote request can never supply a different path or command.
type localChatAdapter struct {
	cfg                            *nodeConfig
	driver, workspaceID, runtimeID string
}

func (o *managerOptions) registerLocal(cfg *nodeConfig) error {
	for _, root := range cfg.Workspaces {
		ws := stableID(cfg.DeviceID + "/" + root)
		if err := cfg.Managers.register("files-"+ws, "sahayi", &workspaceAdapter{cfg: cfg, root: root, id: ws}); err != nil {
			return err
		}
	}
	if cfg.Chats == nil || len(cfg.Chats.programs) == 0 {
		return nil
	}
	if cfg.ManagerContext == nil || cfg.ManagerTurns == nil {
		return errors.New("missing manager lifecycle")
	}
	for driver := range cfg.Chats.programs {
		for _, root := range cfg.Workspaces {
			ws := stableID(cfg.DeviceID + "/" + root)
			id := driver + "-" + ws
			adapter := &localChatAdapter{cfg, driver, ws, stableID(cfg.DeviceID + "/" + driver)}
			if err := cfg.Managers.register(id, "sahayi", adapter); err != nil {
				return err
			}
		}
	}
	return nil
}
func (a *localChatAdapter) Capabilities() []string {
	return []string{"session.list", "session.read", "session.start", "session.send", "session.stop"}
}
func (a *localChatAdapter) Execute(ctx context.Context, r manager.Request) manager.Result {
	if r.Workspace != "" && r.Workspace != a.workspaceID {
		return manager.Result{Error: "permission_denied"}
	}
	chats := a.cfg.Chats
	if r.Action == "session.list" {
		chats.mu.Lock()
		defer chats.mu.Unlock()
		var result manager.Result
		for _, s := range chats.sessions {
			if s.WorkspaceID == a.workspaceID && s.RuntimeID == a.runtimeID {
				result.Sessions = append(result.Sessions, manager.Session{ID: s.SessionID, Title: s.Title, Agent: a.driver, State: s.State})
			}
		}
		return result
	}
	op := map[string]string{"session.read": "session_history", "session.start": "session_create", "session.send": "session_message", "session.stop": "session_stop"}[r.Action]
	if op == "" {
		return manager.Result{Error: "unsupported"}
	}
	if op != "session_history" && (!a.cfg.AllowReplies || r.Mode == "plan") {
		return manager.Result{Error: "permission_denied"}
	}
	if len(r.Text) > 4096 || strings.ContainsRune(r.Text, 0) {
		return manager.Result{Error: "invalid_text"}
	}
	f := fileRequest{Type: op, RequestID: stableID(localRequestID()), WorkspaceID: a.workspaceID, RuntimeID: a.runtimeID, SessionID: r.SessionID, Text: r.Text}
	if op == "session_create" {
		f.Text = string([]rune(r.Text)[:min(100, len([]rune(r.Text)))])
	}
	// The turn outlives the calling socket. History and stop use a fresh RPC.
	raw, finish := chats.prepare(a.cfg.ManagerContext, *a.cfg, f)
	if op == "session_create" && raw["error"] == nil && strings.TrimSpace(r.Text) != "" {
		f.Type = "session_message"
		f.SessionID, _ = raw["session_id"].(string)
		f.Text = r.Text
		raw, finish = chats.prepare(a.cfg.ManagerContext, *a.cfg, f)
	}
	if finish != nil {
		a.cfg.ManagerTurns.Add(1)
		go func() { defer a.cfg.ManagerTurns.Done(); finish() }()
		return manager.Result{SessionID: f.SessionID}
	}
	var result manager.Result
	data, err := json.Marshal(raw)
	if err != nil || json.Unmarshal(data, &result) != nil {
		return manager.Result{Error: "invalid_result"}
	}
	return result
}
