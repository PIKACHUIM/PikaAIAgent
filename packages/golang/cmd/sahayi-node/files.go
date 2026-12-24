package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const fileLimit = 8192

type fileRequest struct {
	Type        string `json:"type"`
	SessionID   string `json:"session_id,omitempty"`
	RuntimeID   string `json:"runtime_id,omitempty"`
	RequestID   string `json:"request_id"`
	WorkspaceID string `json:"workspace_id"`
	Path        string `json:"path"`
	Text        string `json:"text"`
	Revision    string `json:"revision"`
	ManagerID   string `json:"manager_id,omitempty"`
	Action      string `json:"action,omitempty"`
	Mode        string `json:"mode,omitempty"`
	Workspace   string `json:"workspace,omitempty"`
	ClientPub   string `json:"client_pub,omitempty"`
	Nonce       string `json:"nonce,omitempty"`
	Ciphertext  string `json:"ciphertext,omitempty"`
}

func workspaceFile(cfg nodeConfig, req fileRequest) map[string]any {
	result := map[string]any{"type": "file_result", "request_id": req.RequestID}
	fail := func(code string) map[string]any { result["error"] = code; return result }
	if req.Type == "file_write" && !cfg.AllowWrites {
		return fail("read_only")
	}
	var dir string
	for _, candidate := range cfg.Workspaces {
		if stableID(cfg.DeviceID+"/"+candidate) == req.WorkspaceID {
			dir = candidate
			break
		}
	}
	if dir == "" || !filepath.IsLocal(req.Path) || strings.ContainsAny(req.Path, "\\:\x00") || len(req.Path) > 1024 {
		return fail("invalid_path")
	}
	for _, part := range strings.Split(req.Path, "/") {
		if strings.HasPrefix(part, ".") && part != "." {
			return fail("invalid_path")
		}
		if part == ".." {
			return fail("invalid_path")
		}
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fail("unavailable")
	}
	defer root.Close()
	name := filepath.FromSlash(req.Path)
	if req.Type == "file_list" {
		info, err := root.Stat(name)
		if err != nil || !info.IsDir() {
			return fail("unavailable")
		}
		directory, err := root.Open(name)
		if err != nil {
			return fail("unavailable")
		}
		defer directory.Close()
		entries, err := directory.ReadDir(129)
		if err != nil && !errors.Is(err, io.EOF) {
			return fail("unavailable")
		}
		limited := len(entries) > 128
		if limited {
			entries = entries[:128]
		}
		listed := make([]map[string]any, 0, len(entries))
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") || len(entry.Name()) > 255 || (!entry.IsDir() && !entry.Type().IsRegular()) {
				continue
			}
			listed = append(listed, map[string]any{"name": entry.Name(), "directory": entry.IsDir()})
		}
		result["entries"] = listed
		result["limited"] = limited
		return result
	}
	content, mode, err := readWorkspaceText(root, name)
	if err != nil {
		return fail("unavailable")
	}
	revision := contentRevision(content)
	if req.Type == "file_read" {
		result["text"], result["revision"] = string(content), revision
		return result
	}
	if len(req.Text) > fileLimit || strings.ContainsRune(req.Text, 0) {
		return fail("invalid_text")
	}
	if req.Revision != revision {
		return fail("conflict")
	}
	temp := filepath.Join(filepath.Dir(name), ".sahayi-"+rand.Text())
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode.Perm())
	if err != nil {
		return fail("unavailable")
	}
	defer root.Remove(temp)
	_, writeErr := io.WriteString(file, req.Text)
	if errors.Join(writeErr, file.Close()) != nil {
		return fail("unavailable")
	}
	latest, _, err := readWorkspaceText(root, name)
	if err != nil || contentRevision(latest) != revision {
		return fail("conflict")
	}
	if err := root.Rename(temp, name); err != nil {
		return fail("unavailable")
	}
	result["revision"] = contentRevision([]byte(req.Text))
	return result
}

func readWorkspaceText(root *os.Root, name string) ([]byte, os.FileMode, error) {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > fileLimit {
		return nil, 0, errors.New("file unavailable")
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, 0, errors.New("file changed")
	}
	content, err := io.ReadAll(io.LimitReader(file, fileLimit+1))
	if err != nil || len(content) > fileLimit || !utf8.Valid(content) || strings.ContainsRune(string(content), 0) {
		return nil, 0, errors.New("invalid text")
	}
	return content, info.Mode(), nil
}

func contentRevision(value []byte) string {
	hash := sha256.Sum256(value)
	return hex.EncodeToString(hash[:])
}
