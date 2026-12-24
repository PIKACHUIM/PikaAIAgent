package manager

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Adapter is the manager-facing contract implemented by local and external clients.
// Implementations must only expose capabilities that they can verify at runtime.
type Adapter interface {
	Capabilities() []string
	Execute(context.Context, Request) Result
}

const (
	externalCommandTimeout = 10 * time.Second
	externalOutputLimit    = 256 * 1024
)

var errExternalOutputLimit = errors.New("output_limit")

type externalAdapter struct {
	provider   string
	binary     string
	workspace  string
	writable   bool
	prefixArgs []string
}

// NewExternal creates a connector for a documented Ovis or Orca CLI.
// binary and workspace must be absolute paths. The connector never invokes a shell;
// workspace is the only local scope from which sessions may be selected.
func NewExternal(provider, binary, workspace string, writable bool) (Adapter, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if provider != "ovis" && provider != "orca" {
		return nil, errors.New("unsupported_provider")
	}
	binary = strings.TrimSpace(binary)
	if binary == "" || !filepath.IsAbs(binary) {
		return nil, errors.New("invalid_binary")
	}
	binaryInfo, err := os.Stat(binary)
	if err != nil {
		return nil, errors.New("binary_unavailable")
	}
	if binaryInfo.IsDir() {
		return nil, errors.New("invalid_binary")
	}
	// Shell scripts can reinterpret arguments and violate the connector boundary.
	switch strings.ToLower(filepath.Ext(binary)) {
	case ".cmd", ".bat", ".ps1", ".com":
		return nil, errors.New("invalid_binary")
	}
	workspace, err = canonicalDirectory(workspace)
	if err != nil {
		return nil, err
	}
	return &externalAdapter{provider: provider, binary: binary, workspace: workspace, writable: writable}, nil
}

func (e *externalAdapter) Capabilities() []string {
	capabilities := []string{"session.list", "session.read"}
	if e.writable {
		// Both CLIs document session.send. Neither exposes a safe, session-scoped
		// stop verb in the public surface, so session.stop is deliberately omitted.
		capabilities = append(capabilities, "session.send")
	}
	return capabilities
}

func (e *externalAdapter) Execute(ctx context.Context, request Request) Result {
	workspace, errCode := e.requestWorkspace(request.Workspace)
	if errCode != "" {
		return Result{Error: errCode}
	}
	switch request.Action {
	case "session.list":
		if e.provider == "ovis" {
			return e.ovisList(ctx, workspace)
		}
		return e.orcaList(ctx, workspace)
	case "session.read":
		if request.SessionID == "" {
			return Result{Error: "missing_session"}
		}
		if e.provider == "ovis" {
			return e.ovisRead(ctx, workspace, request.SessionID)
		}
		return e.orcaRead(ctx, workspace, request.SessionID)
	case "session.send":
		if !e.writable {
			return Result{Error: "unsupported"}
		}
		if request.SessionID == "" || strings.TrimSpace(request.Text) == "" || len([]byte(request.Text)) > 8192 {
			return Result{Error: "invalid_request"}
		}
		if e.provider == "ovis" {
			return e.ovisSend(ctx, workspace, request.SessionID, request.Text)
		}
		return e.orcaSend(ctx, workspace, request.SessionID, request.Text)
	default:
		return Result{Error: "unsupported"}
	}
}

func (e *externalAdapter) requestWorkspace(requested string) (string, string) {
	if strings.TrimSpace(requested) == "" {
		return e.workspace, ""
	}
	resolved, err := canonicalDirectory(requested)
	if err != nil {
		return "", "permission_denied"
	}
	if !pathWithin(e.workspace, resolved) {
		return "", "permission_denied"
	}
	return resolved, ""
}

func (e *externalAdapter) ovisList(ctx context.Context, workspace string) Result {
	workspaces, code := e.ovisWorkspaces(ctx, workspace)
	if code != "" {
		return Result{Error: code}
	}
	value, code := e.run(ctx, workspace, "sdk", "call", "sessions.list", "--read-only", "--json")
	if code != "" {
		return Result{Error: code}
	}
	items := arrayValue(value, "sessions")
	sessions := make([]Session, 0, len(items))
	for _, item := range items {
		row, ok := objectValue(item)
		if !ok {
			continue
		}
		workspaceID := stringValue(row, "workspaceId", "workspace_id")
		workspacePath := workspaces[workspaceID]
		if workspacePath == "" || !pathWithin(workspace, workspacePath) {
			continue
		}
		id := stringValue(row, "paneId", "pane_id", "id")
		if id == "" {
			continue
		}
		sessions = append(sessions, Session{
			ID:    id,
			Title: stringValue(row, "label", "title"),
			Agent: stringValue(row, "agent"),
			State: normalizeOvisState(stringValue(row, "displayStatus", "status")),
		})
	}
	return Result{Sessions: sessions}
}

func (e *externalAdapter) ovisWorkspaces(ctx context.Context, workspace string) (map[string]string, string) {
	value, code := e.run(ctx, workspace, "sdk", "call", "workspaces.list", "--read-only", "--json")
	if code != "" {
		return nil, code
	}
	result := make(map[string]string)
	for _, item := range arrayValue(value, "workspaces") {
		row, ok := objectValue(item)
		if !ok {
			continue
		}
		id := stringValue(row, "workspaceId", "workspace_id", "id")
		path := stringValue(row, "path", "checkout_path", "checkoutPath")
		if path == "" {
			if worktree, ok := row["worktree"].(map[string]any); ok {
				path = stringValue(worktree, "checkout_path", "checkoutPath", "path")
			}
		}
		if id == "" || path == "" {
			continue
		}
		canonical, err := canonicalDirectory(path)
		if err == nil {
			result[id] = canonical
		}
	}
	return result, ""
}

func (e *externalAdapter) ovisCandidate(ctx context.Context, workspace, sessionID string) (ovisSession, string) {
	workspaces, code := e.ovisWorkspaces(ctx, workspace)
	if code != "" {
		return ovisSession{}, code
	}
	value, code := e.run(ctx, workspace, "sdk", "call", "sessions.list", "--read-only", "--json")
	if code != "" {
		return ovisSession{}, code
	}
	for _, item := range arrayValue(value, "sessions") {
		row, ok := objectValue(item)
		if !ok || stringValue(row, "paneId", "pane_id", "id") != sessionID {
			continue
		}
		workspacePath := workspaces[stringValue(row, "workspaceId", "workspace_id")]
		if workspacePath == "" || !pathWithin(workspace, workspacePath) {
			return ovisSession{}, "unavailable"
		}
		return ovisSession{
			id:     sessionID,
			target: row["target"],
		}, ""
	}
	return ovisSession{}, "not_found"
}

type ovisSession struct {
	id     string
	target any
}

func (e *externalAdapter) ovisRead(ctx context.Context, workspace, sessionID string) Result {
	if _, code := e.ovisCandidate(ctx, workspace, sessionID); code != "" {
		return Result{Error: code}
	}
	input, _ := json.Marshal(map[string]string{"paneId": sessionID})
	value, code := e.run(ctx, workspace, "sdk", "call", "sessions.read", "--read-only", "--json", "--input", string(input))
	if code != "" {
		return Result{SessionID: sessionID, Error: code}
	}
	return Result{SessionID: sessionID, Messages: ovisMessages(value)}
}

func (e *externalAdapter) ovisSend(ctx context.Context, workspace, sessionID, text string) Result {
	candidate, code := e.ovisCandidate(ctx, workspace, sessionID)
	if code != "" {
		return Result{Error: code}
	}
	if candidate.target == nil {
		// Sending without the target returned by sessions.list can land in a
		// different conversation after a pane switch, so fail closed.
		return Result{Error: "unsupported"}
	}
	input, _ := json.Marshal(map[string]any{"paneId": sessionID, "message": text, "target": candidate.target})
	_, code = e.run(ctx, workspace, "sdk", "call", "sessions.send", "--json", "--input", string(input))
	if code != "" {
		return Result{SessionID: sessionID, Error: code}
	}
	return Result{SessionID: sessionID}
}

func (e *externalAdapter) orcaList(ctx context.Context, workspace string) Result {
	worktrees, code := e.orcaWorktrees(ctx, workspace)
	if code != "" {
		return Result{Error: code}
	}
	value, code := e.run(ctx, workspace, "agent", "list", "--json")
	if code != "" {
		return Result{Error: code}
	}
	sessions := make([]Session, 0)
	for _, item := range arrayValue(value, "agents") {
		row, ok := objectValue(item)
		if !ok {
			continue
		}
		worktreeID := stringValue(row, "worktreeId", "worktree_id")
		if worktrees[worktreeID] == "" || !pathWithin(workspace, worktrees[worktreeID]) {
			continue
		}
		id := stringValue(row, "orcaSessionId", "orca_session_id", "id")
		if id == "" {
			continue
		}
		sessions = append(sessions, Session{
			ID:    id,
			Title: stringValue(row, "title", "workspace"),
			Agent: stringValue(row, "agent"),
			State: normalizeOrcaState(stringValue(row, "state")),
		})
	}
	return Result{Sessions: sessions}
}

func (e *externalAdapter) orcaWorktrees(ctx context.Context, workspace string) (map[string]string, string) {
	value, code := e.run(ctx, workspace, "worktree", "list", "--json")
	if code != "" {
		return nil, code
	}
	result := make(map[string]string)
	for _, item := range arrayValue(value, "worktrees") {
		row, ok := objectValue(item)
		if !ok {
			continue
		}
		id := stringValue(row, "id", "worktreeId", "worktree_id")
		path := stringValue(row, "path", "checkout_path", "checkoutPath")
		if git, ok := row["git"].(map[string]any); ok && path == "" {
			path = stringValue(git, "path")
		}
		if id == "" || path == "" {
			continue
		}
		canonical, err := canonicalDirectory(path)
		if err == nil {
			result[id] = canonical
		}
	}
	return result, ""
}

type orcaSession struct {
	id   string
	kind string
}

func (e *externalAdapter) orcaCandidate(ctx context.Context, workspace, sessionID string) (orcaSession, string) {
	worktrees, code := e.orcaWorktrees(ctx, workspace)
	if code != "" {
		return orcaSession{}, code
	}
	value, code := e.run(ctx, workspace, "agent", "list", "--json")
	if code != "" {
		return orcaSession{}, code
	}
	for _, item := range arrayValue(value, "agents") {
		row, ok := objectValue(item)
		if !ok || stringValue(row, "orcaSessionId", "orca_session_id", "id") != sessionID {
			continue
		}
		worktreeID := stringValue(row, "worktreeId", "worktree_id")
		if worktrees[worktreeID] == "" || !pathWithin(workspace, worktrees[worktreeID]) {
			return orcaSession{}, "unavailable"
		}
		return orcaSession{id: sessionID, kind: stringValue(row, "kind")}, ""
	}
	return orcaSession{}, "not_found"
}

func (e *externalAdapter) orcaRead(ctx context.Context, workspace, sessionID string) Result {
	if _, code := e.orcaCandidate(ctx, workspace, sessionID); code != "" {
		return Result{Error: code}
	}
	value, code := e.run(ctx, workspace, "agent", "read", sessionID, "--json")
	if code != "" {
		return Result{SessionID: sessionID, Error: code}
	}
	return Result{SessionID: sessionID, Messages: orcaMessages(value)}
}

func (e *externalAdapter) orcaSend(ctx context.Context, workspace, sessionID, text string) Result {
	candidate, code := e.orcaCandidate(ctx, workspace, sessionID)
	if code != "" {
		return Result{Error: code}
	}
	if candidate.kind != "chat" {
		return Result{Error: "unsupported"}
	}
	_, code = e.run(ctx, workspace, "agent", "send", sessionID, text, "--json")
	if code != "" {
		return Result{SessionID: sessionID, Error: code}
	}
	return Result{SessionID: sessionID}
}

func (e *externalAdapter) run(parent context.Context, workspace string, args ...string) (any, string) {
	ctx, cancel := context.WithTimeout(parent, externalCommandTimeout)
	defer cancel()
	commandArgs := append(append([]string(nil), e.prefixArgs...), args...)
	cmd := exec.CommandContext(ctx, e.binary, commandArgs...)
	cmd.Dir = workspace
	var stdout, stderr limitedBuffer
	stdout.limit, stderr.limit = externalOutputLimit, externalOutputLimit
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(err, errExternalOutputLimit) || stdout.overflow || stderr.overflow {
			return nil, "output_limit"
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, "timeout"
		}
		return nil, "unavailable"
	}
	if stdout.Len() == 0 {
		return nil, "invalid_output"
	}
	var value any
	if err := json.Unmarshal(stdout.Bytes(), &value); err != nil {
		return nil, "invalid_output"
	}
	if root, ok := objectValue(value); ok {
		if raw, exists := root["error"]; exists {
			if message, ok := raw.(string); ok && strings.TrimSpace(message) != "" {
				return nil, normalizeExternalError(message)
			}
		}
	}
	return value, ""
}

type limitedBuffer struct {
	bytes.Buffer
	limit    int
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.limit <= 0 {
		b.overflow = true
		return 0, errExternalOutputLimit
	}
	if len(p) > b.limit {
		_, _ = b.Buffer.Write(p[:b.limit])
		b.limit = 0
		b.overflow = true
		return len(p), errExternalOutputLimit
	}
	b.limit -= len(p)
	return b.Buffer.Write(p)
}

func canonicalDirectory(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || !filepath.IsAbs(value) {
		return "", errors.New("invalid_workspace")
	}
	resolved, err := filepath.EvalSymlinks(value)
	if err != nil {
		return "", errors.New("workspace_unavailable")
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", errors.New("invalid_workspace")
	}
	return filepath.Clean(resolved), nil
}

func pathWithin(root, candidate string) bool {
	rel, err := filepath.Rel(root, candidate)
	if err != nil || filepath.IsAbs(rel) || rel == ".." {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func objectValue(value any) (map[string]any, bool) {
	row, ok := value.(map[string]any)
	return row, ok
}

func unwrapResult(value any) any {
	if row, ok := objectValue(value); ok {
		if result, exists := row["result"]; exists {
			return result
		}
	}
	return value
}

func arrayValue(value any, key string) []any {
	value = unwrapResult(value)
	if row, ok := objectValue(value); ok {
		if array, ok := row[key].([]any); ok {
			return array
		}
	}
	if array, ok := value.([]any); ok {
		return array
	}
	return nil
}

func stringValue(row map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := row[key].(string); ok && strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func normalizeOvisState(value string) string {
	switch strings.ToLower(value) {
	case "idle", "done", "ready":
		return "idle"
	case "working", "running":
		return "running"
	case "blocked", "waiting", "failed":
		return "waiting_for_user"
	default:
		return "unavailable"
	}
}

func normalizeOrcaState(value string) string {
	switch strings.ToLower(value) {
	case "done", "idle":
		return "idle"
	case "working", "running":
		return "running"
	case "blocked", "waiting":
		return "waiting_for_user"
	default:
		return "unavailable"
	}
}

func ovisMessages(value any) []Message {
	value = unwrapResult(value)
	row, _ := objectValue(value)
	turns, _ := row["turns"].([]any)
	messages := make([]Message, 0)
	for _, rawTurn := range turns {
		turn, ok := objectValue(rawTurn)
		if !ok {
			continue
		}
		role := stringValue(turn, "role")
		parts, _ := turn["parts"].([]any)
		var text strings.Builder
		for _, rawPart := range parts {
			part, ok := objectValue(rawPart)
			if !ok || stringValue(part, "kind") != "text" {
				continue
			}
			text.WriteString(stringValue(part, "text"))
		}
		if role != "" && text.Len() > 0 {
			messages = append(messages, Message{Role: role, Text: text.String()})
		}
	}
	return messages
}

func orcaMessages(value any) []Message {
	value = unwrapResult(value)
	row, _ := objectValue(value)
	entries, _ := row["entries"].([]any)
	messages := make([]Message, 0)
	for _, rawEntry := range entries {
		entry, ok := objectValue(rawEntry)
		if !ok {
			continue
		}
		kind := stringValue(entry, "kind")
		text := stringValue(entry, "text")
		role := stringValue(entry, "role")
		if kind == "message" && role != "" && text != "" {
			messages = append(messages, Message{Role: role, Text: text})
		} else if kind == "error" && text != "" {
			messages = append(messages, Message{Role: "error", Text: text})
		} else if (kind == "question" || kind == "approval") && text != "" {
			messages = append(messages, Message{Role: "user", Text: text})
		}
	}
	return messages
}

func normalizeExternalError(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	switch {
	case strings.Contains(value, "unsupported"), strings.Contains(value, "method_not_found"):
		return "unsupported"
	case strings.Contains(value, "not_found"), strings.Contains(value, "unknown"):
		return "not_found"
	case strings.Contains(value, "permission"), strings.Contains(value, "unauthorized"), strings.Contains(value, "forbidden"):
		return "permission_denied"
	case strings.Contains(value, "invalid"):
		return "invalid_request"
	default:
		return "unavailable"
	}
}
