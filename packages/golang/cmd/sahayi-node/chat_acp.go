package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"strings"
	"time"
)

type acpFrame struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
	Params struct {
		SessionID string `json:"sessionId"`
		Update    struct {
			Kind    string `json:"sessionUpdate"`
			Content struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"update"`
	} `json:"params"`
}

func runBuddyACP(ctx context.Context, path, root, prompt string, resume *string, servers ...acpHTTPServer) (string, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--acp", root)
	cmd.Dir = root
	cmd.WaitDelay = time.Second
	input, err := cmd.StdinPipe()
	if err != nil {
		return "", err
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	if err = cmd.Start(); err != nil {
		return "", err
	}
	stopRead := context.AfterFunc(ctx, func() { _ = output.Close(); _ = input.Close() })
	defer stopRead()
	defer func() { cancel(); input.Close(); output.Close(); cmd.Wait() }()
	return buddyConversation(input, output, root, prompt, resume, servers...)
}
func buddyConversation(input io.Writer, output io.Reader, root, prompt string, resume *string, servers ...acpHTTPServer) (string, error) {
	scan := bufio.NewScanner(output)
	scan.Buffer(make([]byte, 4096), 256*1024)
	enc := json.NewEncoder(input)
	var text strings.Builder
	var sessionID string
	call := func(id int, name string, params any) (json.RawMessage, error) {
		if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "method": name, "params": params}); err != nil {
			return nil, err
		}
		for scan.Scan() {
			var f acpFrame
			if err := json.Unmarshal(scan.Bytes(), &f); err != nil {
				return nil, err
			}
			if f.Method != "" && len(f.ID) > 0 {
				reply := map[string]any{"jsonrpc": "2.0", "id": f.ID}
				if f.Method == "session/request_permission" {
					reply["result"] = map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}
				} else {
					reply["error"] = map[string]any{"code": -32601, "message": "Unsupported client capability"}
				}
				if err := enc.Encode(reply); err != nil {
					return nil, err
				}
				continue
			}
			if f.Method == "session/update" && sessionID != "" && f.Params.SessionID == sessionID && f.Params.Update.Kind == "agent_message_chunk" && f.Params.Update.Content.Type == "text" && text.Len() < 4096 {
				s := f.Params.Update.Content.Text
				text.WriteString(s[:min(len(s), 4096-text.Len())])
			}
			var responseID int
			if f.Method != "" || json.Unmarshal(f.ID, &responseID) != nil || responseID != id {
				continue
			}
			if len(f.Error) > 0 || len(f.Result) == 0 {
				return nil, errors.New("ACP request rejected")
			}
			return f.Result, nil
		}
		return nil, io.ErrUnexpectedEOF
	}
	hello, err := call(1, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{}})
	if err != nil {
		return "", err
	}
	var version struct {
		Version      int `json:"protocolVersion"`
		Capabilities struct {
			Load bool `json:"loadSession"`
			MCP  struct {
				HTTP bool `json:"http"`
			} `json:"mcpCapabilities"`
		} `json:"agentCapabilities"`
	}
	if json.Unmarshal(hello, &version) != nil || version.Version != 1 {
		return "", errors.New("unsupported ACP version")
	}
	method := "session/new"
	if len(servers) > 0 && !version.Capabilities.MCP.HTTP {
		return "", errors.New("ACP runtime lacks HTTP MCP support")
	}
	if servers == nil {
		servers = []acpHTTPServer{}
	}
	params := map[string]any{"cwd": root, "mcpServers": servers}
	if resume != nil && *resume != "" {
		if !version.Capabilities.Load {
			return "", errors.New("ACP cannot load saved session")
		}
		method = "session/load"
		params["sessionId"] = *resume
	}
	created, err := call(2, method, params)
	if err != nil {
		return "", err
	}
	var session struct {
		ID    string `json:"sessionId"`
		Modes struct {
			Available []struct {
				ID string `json:"id"`
			} `json:"availableModes"`
		} `json:"modes"`
	}
	if err := json.Unmarshal(created, &session); err != nil {
		return "", err
	}
	if method == "session/load" {
		if session.ID != "" && session.ID != *resume {
			return "", errors.New("ACP session mismatch")
		}
		session.ID = *resume
	}
	if session.ID == "" || len(session.ID) > 256 {
		return "", errors.New("ACP missing session")
	}
	sessionID = session.ID
	readonly := false
	for _, mode := range session.Modes.Available {
		if mode.ID == "ask" {
			readonly = true
			break
		}
	}
	if !readonly {
		return "", errors.New("ACP ask mode unavailable")
	}
	if _, err = call(3, "session/set_mode", map[string]any{"sessionId": sessionID, "modeId": "ask"}); err != nil {
		return "", err
	}
	_, err = call(4, "session/prompt", map[string]any{"sessionId": sessionID, "prompt": []map[string]string{{"type": "text", "text": prompt}}})
	if err != nil {
		return "", err
	}
	if resume != nil && version.Capabilities.Load {
		*resume = sessionID
	}
	return chatText(text.String())
}
