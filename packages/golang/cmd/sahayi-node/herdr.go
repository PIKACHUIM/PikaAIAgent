package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

var localTerminal = regexp.MustCompile(`^t[0-9a-f]+$`)
var remoteSessionID = regexp.MustCompile(`^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

type herdrTerminal struct {
	Address    string `json:"address"`
	CreatedAt  int64  `json:"created_ms"`
	Cwd        string `json:"cwd"`
	Title      string `json:"title"`
	State      string `json:"state"`
	Foreground struct {
		Cwd  string `json:"cwd"`
		Name string `json:"name"`
	} `json:"foreground"`
	Status struct {
		State string `json:"state"`
		App   string `json:"app"`
	} `json:"status"`
}

type remoteSession struct {
	Type        string `json:"type"`
	SessionID   string `json:"session_id"`
	WorkspaceID string `json:"workspace_id"`
	RuntimeID   string `json:"runtime_id"`
	Cursor      int64  `json:"cursor"`
	State       string `json:"state"`
	Title       string `json:"title"`
	address     string
}

type workspaceInfo struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	RuntimeIDs    []string `json:"runtime_ids"`
	Writable      bool     `json:"writable"`
	TaskAvailable bool     `json:"task_available,omitempty"`
}

func herdrRPC(ctx context.Context, method string, params any, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "hc", "connect")
	input, err := command.StdinPipe()
	if err != nil {
		return err
	}
	output, err := command.StdoutPipe()
	if err != nil {
		return err
	}
	if err = command.Start(); err != nil {
		return err
	}
	defer func() { cancel(); _ = input.Close(); _ = command.Wait() }()
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 4096), 256*1024)
	call := func(id int, name string, arguments any, result any) error {
		if err := json.NewEncoder(input).Encode(map[string]any{"jsonrpc": "2.0", "id": id, "method": name, "params": arguments}); err != nil {
			return err
		}
		for scanner.Scan() {
			var response struct {
				ID     int             `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  json.RawMessage `json:"error"`
			}
			if json.Unmarshal(scanner.Bytes(), &response) != nil || response.ID != id {
				continue
			}
			if len(response.Error) > 0 {
				return errors.New("Herdr 拒绝请求")
			}
			return json.Unmarshal(response.Result, result)
		}
		return errors.New("Herdr 未返回响应")
	}
	var hello struct {
		Generation int `json:"generation"`
	}
	if err := call(1, "hello", map[string]int{"generation": 1}, &hello); err != nil {
		return err
	}
	if hello.Generation != 1 {
		return errors.New("Herdr 协议版本不兼容")
	}
	return call(2, method, params, out)
}

func visibleSessions(device, scope string, roots []string, terminals []herdrTerminal) ([]workspaceInfo, []remoteSession) {
	workspaces := []workspaceInfo{}
	sessions := []remoteSession{}
	if len(roots) == 0 || scope == "" {
		return workspaces, sessions
	}
	runtimeID := stableID(device + "/herdr-core")
	rootIDs := make(map[string]string, len(roots))
	for _, root := range roots {
		if _, exists := rootIDs[root]; exists {
			continue
		}
		workspaceID := stableID(device + "/" + root)
		rootIDs[root] = workspaceID
		name := []rune(filepath.Base(root))
		if len(name) > 64 {
			name = name[:64]
		}
		workspaces = append(workspaces, workspaceInfo{ID: workspaceID, Name: string(name), RuntimeIDs: []string{runtimeID}})
	}
	for _, terminal := range terminals {
		if len(sessions) == 12 {
			break
		}
		if !localTerminal.MatchString(terminal.Address) {
			continue
		}
		if !filepath.IsAbs(terminal.Cwd) {
			continue
		}
		actual, err := filepath.EvalSymlinks(terminal.Cwd)
		if err != nil {
			continue
		}
		var matchedRoot string
		for _, root := range roots {
			relative, err := filepath.Rel(root, actual)
			if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && len(root) > len(matchedRoot) {
				matchedRoot = root
			}
		}
		if matchedRoot == "" {
			continue
		}
		state := "unavailable"
		switch terminal.Status.State {
		case "working":
			state = "running"
		case "blocked":
			state = "waiting_for_user"
		case "idle", "done":
			state = "idle"
		}
		if terminal.State == "finished" {
			state = "exited"
		}
		title := []rune(terminal.Title)
		if len(title) > 100 {
			title = title[:100]
		}
		if len(title) == 0 {
			title = []rune(terminal.Address)
		}
		sessions = append(sessions, remoteSession{"session_state", stableID(device + "/" + scope + "/" + terminal.Address + "/" + strconv.FormatInt(terminal.CreatedAt, 10)), rootIDs[matchedRoot], runtimeID, 0, state, string(title), terminal.Address})
	}
	return workspaces, sessions
}

func sessionReply(ctx context.Context, cfg nodeConfig, request fileRequest) map[string]any {
	result := map[string]any{"type": "file_result", "request_id": request.RequestID}
	result["error"] = "unavailable"
	text := strings.TrimSpace(request.Text)
	if !cfg.AllowReplies || text == "" || len(text) > 2048 || strings.ContainsFunc(text, func(r rune) bool { return r < 32 || (r >= 127 && r <= 159) }) || strings.HasPrefix(text, "/") || strings.HasPrefix(text, "!") || !remoteSessionID.MatchString(request.SessionID) {
		return result
	}
	var listing struct {
		Terminals []herdrTerminal `json:"terminals"`
	}
	if err := herdrRPC(ctx, "terminal.list", map[string]bool{}, &listing); err != nil {
		return result
	}
	_, sessions := visibleSessions(cfg.DeviceID, "herdr-core", cfg.Workspaces, listing.Terminals)
	for _, session := range sessions {
		if session.SessionID != request.SessionID || session.WorkspaceID != request.WorkspaceID || session.State != "idle" {
			continue
		}
		for _, terminal := range listing.Terminals {
			if terminal.Address != session.address || terminal.CreatedAt <= 0 || terminal.State != "live" {
				continue
			}
			switch terminal.Status.App {
			case "codex", "claude-code", "codebuddy", "workbuddy":
				var response json.RawMessage
				if err := herdrRPC(ctx, "terminal.send", map[string]string{"terminal": session.address, "text": text, "if": "idle"}, &response); err == nil {
					delete(result, "error")
				} else {
					result["error"] = "delivery_unknown"
				}
			}
			return result
		}
	}
	return result
}

func publishScreen(ctx context.Context, socket *websocket.Conn, cfg nodeConfig, sessionID string) error {
	var listing struct {
		Terminals []herdrTerminal `json:"terminals"`
	}
	unavailable := func() error {
		return wsjson.Write(ctx, socket, map[string]any{"type": "session_screen", "session_id": sessionID, "available": false, "text": ""})
	}
	if !remoteSessionID.MatchString(sessionID) {
		return nil
	}
	if err := herdrRPC(ctx, "terminal.list", map[string]bool{"all": true}, &listing); err != nil {
		return unavailable()
	}
	_, sessions := visibleSessions(cfg.DeviceID, "herdr-core", cfg.Workspaces, listing.Terminals)
	for _, session := range sessions {
		if session.SessionID != sessionID {
			continue
		}
		var screen struct {
			Text string `json:"text"`
		}
		if err := herdrRPC(ctx, "terminal.read", map[string]any{"terminal": session.address, "lines": 0}, &screen); err != nil {
			return unavailable()
		}
		// Recheck the binding before releasing output. A terminal can exit or be
		// replaced while Herdr is processing a snapshot request.
		if err := herdrRPC(ctx, "terminal.list", map[string]bool{"all": true}, &listing); err != nil {
			return unavailable()
		}
		_, current := visibleSessions(cfg.DeviceID, "herdr-core", cfg.Workspaces, listing.Terminals)
		if !slices.ContainsFunc(current, func(candidate remoteSession) bool {
			return candidate.SessionID == sessionID && candidate.WorkspaceID == session.WorkspaceID
		}) {
			return unavailable()
		}
		text := []rune(screen.Text)
		if len(text) > 8000 {
			text = text[len(text)-8000:]
		}
		return wsjson.Write(ctx, socket, map[string]any{"type": "session_screen", "session_id": sessionID, "available": true, "reply_available": cfg.AllowReplies && session.State == "idle", "text": string(text)})
	}
	return unavailable()
}
