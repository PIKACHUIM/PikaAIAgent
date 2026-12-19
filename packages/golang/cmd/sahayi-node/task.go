package main

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const taskOutputLimit = 8192

type taskOutput struct {
	data      bytes.Buffer
	truncated bool
}

func (o *taskOutput) Write(p []byte) (int, error) {
	remaining := taskOutputLimit - o.data.Len()
	if len(p) > remaining {
		o.truncated = true
	}
	_, _ = o.data.Write(p[:min(remaining, len(p))])
	return len(p), nil
}

func workspaceTask(ctx context.Context, cfg nodeConfig, req fileRequest) map[string]any {
	result := map[string]any{"type": "file_result", "request_id": req.RequestID}
	if len(cfg.Task) == 0 {
		result["error"] = "unavailable"
		return result
	}
	var root string
	for _, dir := range cfg.Workspaces {
		if stableID(cfg.DeviceID+"/"+dir) == req.WorkspaceID {
			root = dir
			break
		}
	}
	resolved, err := filepath.EvalSymlinks(root)
	if root == "" || err != nil || resolved != root {
		result["error"] = "invalid_path"
		return result
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, cfg.Task[0], cfg.Task[1:]...)
	cmd.Dir = resolved
	cmd.WaitDelay = time.Second
	var output taskOutput
	cmd.Stdout, cmd.Stderr = &output, &output
	err = cmd.Run()
	result["text"] = strings.ToValidUTF8(output.data.String(), "�")
	result["limited"] = output.truncated
	if ctx.Err() != nil {
		result["exit_code"] = -1
		return result
	}
	var exit *exec.ExitError
	switch {
	case err == nil:
		result["exit_code"] = 0
	case errors.As(err, &exit):
		result["exit_code"] = exit.ExitCode()
	default:
		result["error"] = "unavailable"
	}
	return result
}
