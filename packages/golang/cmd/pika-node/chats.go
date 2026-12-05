package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type chatMessage struct {
	Role string `json:"role"`
	Text string `json:"text"`
}
type chatSession struct {
	remoteSession
	messages []chatMessage
	cancel   context.CancelFunc
	upstream string
	latest   string
}
type chatManager struct {
	store         *chatStore
	storageFailed bool
	mu            sync.Mutex
	programs      map[string]string
	sessions      []*chatSession
	run           func(context.Context, string, string, string, []chatMessage, string) (string, string, error)
}

func newChatManager() *chatManager { return &chatManager{programs: map[string]string{}, run: runChat} }
func (m *chatManager) authorize(driver string) error {
	name, ok := map[string]string{"codex": "codex", "claude-code": "claude", "codebuddy": "codebuddy", "workbuddy": "buddy"}[driver]
	if !ok {
		return errors.New("未知运行时")
	}
	path, err := exec.LookPath(name)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(path) || slices.Contains([]string{".cmd", ".bat", ".ps1"}, strings.ToLower(filepath.Ext(path))) {
		return errors.New("运行时需要 PATH 中的原生程序或 Unix 可执行入口")
	}
	m.programs[driver] = path
	return nil
}
func (m *chatManager) inventory(runtimes []runtimeInfo, workspaces []workspaceInfo) []remoteSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range runtimes {
		if m.programs[r.Driver] == "" {
			continue
		}
		runtimes[i].Status = "available"
		runtimes[i].Capabilities = []string{"chat"}
		for j := range workspaces {
			workspaces[j].RuntimeIDs = append(workspaces[j].RuntimeIDs, r.ID)
		}
	}
	result := []remoteSession{}
	for i := len(m.sessions) - 1; i >= 0; i-- {
		result = append(result, m.sessions[i].remoteSession)
	}
	return result
}
func chatFailure(req fileRequest, code string) map[string]any {
	return map[string]any{"type": "file_result", "request_id": req.RequestID, "error": code}
}
func chatResult(req fileRequest, s *chatSession) map[string]any {
	return map[string]any{"type": "file_result", "request_id": req.RequestID, "session_id": s.SessionID, "state": s.State, "messages": append([]chatMessage{}, s.messages...)}
}

// prepare reserves a turn synchronously, so a following stop cannot overtake its message.
func (m *chatManager) prepare(ctx context.Context, cfg nodeConfig, req fileRequest) (map[string]any, func() map[string]any) {
	fail := func(code string) (map[string]any, func() map[string]any) { return chatFailure(req, code), nil }
	if m == nil {
		return fail("unavailable")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.storageFailed {
		return fail("storage_failed")
	}
	persist := func(s *chatSession) (map[string]any, func() map[string]any) {
		if m.save() != nil {
			return fail("storage_failed")
		}
		return chatResult(req, s), nil
	}
	var root, driver string
	for _, p := range cfg.Workspaces {
		if stableID(cfg.DeviceID+"/"+p) == req.WorkspaceID {
			actual, err := filepath.EvalSymlinks(p)
			if err == nil && actual == p {
				root = p
			}
			break
		}
	}
	for d := range m.programs {
		if stableID(cfg.DeviceID+"/"+d) == req.RuntimeID {
			driver = d
			break
		}
	}
	if root == "" || driver == "" {
		return fail("unavailable")
	}
	var s *chatSession
	if req.Type == "session_create" {
		if req.SessionID != "" || len([]rune(req.Text)) > 100 {
			return fail("invalid_text")
		}
		id := stableID(cfg.DeviceID + "/chat/" + req.WorkspaceID + "/" + req.RuntimeID + "/" + req.RequestID)
		for _, old := range m.sessions {
			if old.SessionID == id {
				return chatResult(req, old), nil
			}
		}
		if len(m.sessions) >= 12 {
			i := slices.IndexFunc(m.sessions, func(s *chatSession) bool { return s.State == "exited" && s.cancel == nil })
			if i < 0 {
				return fail("busy")
			}
			m.sessions = slices.Delete(m.sessions, i, i+1)
		}
		title := strings.TrimSpace(req.Text)
		if title == "" {
			title = driver
		}
		s = &chatSession{remoteSession: remoteSession{Type: "session_state", SessionID: id, WorkspaceID: req.WorkspaceID, RuntimeID: req.RuntimeID, Title: title, State: "idle"}}
		m.sessions = append(m.sessions, s)
		return persist(s)
	}
	for _, item := range m.sessions {
		if item.SessionID == req.SessionID && item.WorkspaceID == req.WorkspaceID && item.RuntimeID == req.RuntimeID {
			s = item
			break
		}
	}
	if s == nil {
		return fail("unavailable")
	}
	switch req.Type {
	case "session_history":
		return chatResult(req, s), nil
	case "session_stop":
		if s.cancel != nil {
			s.cancel()
		}
		s.State = "exited"
		return persist(s)
	case "session_message":
	default:
		return fail("unavailable")
	}
	if s.State == "waiting_for_user" {
		return fail("result_unknown")
	}
	if s.State == "exited" {
		return fail("unavailable")
	}
	if s.cancel != nil {
		return fail("busy")
	}
	if strings.TrimSpace(req.Text) == "" || len(req.Text) > 4096 || strings.ContainsRune(req.Text, 0) {
		return fail("invalid_text")
	}
	if req.RequestID == s.latest {
		return fail("duplicate")
	}
	s.latest = req.RequestID
	turn, cancel := context.WithTimeout(ctx, 2*time.Minute)
	s.cancel = cancel
	s.State = "running"
	previousMessages := slices.Clone(s.messages)
	s.messages = appendHistory(s.messages, chatMessage{"user", req.Text})
	s.Cursor++
	if m.save() != nil {
		cancel()
		s.cancel = nil
		return fail("storage_failed")
	}
	history := slices.Clone(s.messages)
	upstream := s.upstream
	path := m.programs[driver]
	return nil, func() map[string]any {
		defer cancel()
		var reply string
		var err error
		var config turnConfig
		refs, managed := cfg.ConfigPolicy[root]
		if managed {
			config, err = currentTurnConfig(turn, cfg, req.WorkspaceID, driver, refs)
			if err != nil {
				m.mu.Lock()
				defer m.mu.Unlock()
				s.cancel = nil
				if s.State == "exited" {
					return chatFailure(req, "stopped")
				}
				s.State = "idle"
				s.messages = previousMessages
				s.Cursor--
				if m.save() != nil {
					return chatFailure(req, "storage_failed")
				}
				return chatFailure(req, "config_unavailable")
			}
			// Start fresh so a previous version or MCP grant cannot survive runtime resume.
			reply, _, err = runConfiguredChat(turn, driver, path, root, history, "", config)
			upstream = ""
		} else {
			reply, upstream, err = m.run(turn, driver, path, root, history, upstream)
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		s.cancel = nil
		if s.State == "exited" {
			return chatFailure(req, "stopped")
		}
		s.State = "idle"
		if err != nil || turn.Err() != nil {
			s.markUnknown()
			if m.save() != nil {
				return chatFailure(req, "storage_failed")
			}
			return chatFailure(req, "result_unknown")
		}
		s.upstream = upstream
		s.messages = appendHistory(s.messages, chatMessage{"assistant", reply})
		s.Cursor++
		if m.save() != nil {
			return chatFailure(req, "storage_failed")
		}
		r := chatResult(req, s)
		if managed {
			r["config_version"] = config.version
		}
		r["text"] = reply
		return r
	}
}

// Keep results, including JSON escaping and the repeated latest answer, under relay frame limits.
func appendHistory(history []chatMessage, msg chatMessage) []chatMessage {
	history = append(history, msg)
	for len(history) > 1 {
		b, _ := json.Marshal(history)
		if len(b) <= 12000 && len(history) <= 64 {
			break
		}
		history = history[1:]
	}
	return history
}
func runChat(ctx context.Context, driver, path, root string, history []chatMessage, upstream string) (string, string, error) {
	return runConfiguredChat(ctx, driver, path, root, history, upstream, turnConfig{})
}
func runConfiguredChat(ctx context.Context, driver, path, root string, history []chatMessage, upstream string, config turnConfig) (string, string, error) {
	data, err := json.Marshal(history)
	if err != nil {
		return "", "", err
	}
	prompt := "Continue this conversation and answer the latest user message.\n" + string(data)
	if upstream != "" {
		prompt = history[len(history)-1].Text
	}
	prompt = config.instructions + prompt
	if driver == "workbuddy" {
		reply, err := runBuddyACP(ctx, path, root, prompt, &upstream, config.servers...)
		return reply, upstream, err
	}
	var args []string
	switch driver {
	case "codex":
		args = []string{"exec", "--ignore-user-config", "--ignore-rules", "--disable", "shell_tool", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check", "-"}
	case "claude-code", "codebuddy":
		args = []string{"-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--permission-mode", "dontAsk", "--output-format", "json"}
		if upstream != "" {
			if !remoteSessionID.MatchString(upstream) {
				return "", "", errors.New("invalid saved runtime ID")
			}
			args = append(args, "--resume", upstream)
		}
	default:
		return "", "", errors.New("unknown runtime")
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = root
	cmd.Stdin = strings.NewReader(prompt)
	cmd.WaitDelay = time.Second
	var out taskOutput
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return "", "", err
	}
	if driver == "claude-code" || driver == "codebuddy" {
		var result struct {
			ID     string `json:"session_id"`
			Text   string `json:"result"`
			Failed bool   `json:"is_error"`
		}
		if json.Unmarshal(out.data.Bytes(), &result) != nil || result.Failed || !remoteSessionID.MatchString(result.ID) || (upstream != "" && result.ID != upstream) {
			return "", "", errors.New("invalid runtime session result")
		}
		text, err := chatText(result.Text)
		return text, result.ID, err
	}
	text, err := chatText(out.data.String())
	return text, "", err
}
func chatText(text string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", fmt.Errorf("empty runtime response")
	}
	if len(text) > 4096 {
		text = text[:4096]
	}
	for !utf8.ValidString(text) && len(text) > 0 {
		text = text[:len(text)-1]
	}
	return text, nil
}
