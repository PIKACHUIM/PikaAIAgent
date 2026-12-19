package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Keys are canonical workspace paths. Each map grants specific center MCP IDs
// access to a node-selected, already running loopback HTTP MCP endpoint.
type workspacePolicy map[string]map[string]string

type workspaceResource struct {
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Content string `json:"content,omitempty"`
	Roles   []struct {
		Name   string `json:"name"`
		Prompt string `json:"prompt"`
	} `json:"roles,omitempty"`
}
type turnConfig struct {
	version      string
	instructions string
	servers      []acpHTTPServer
}
type acpHTTPServer struct {
	Type    string   `json:"type"`
	Name    string   `json:"name"`
	URL     string   `json:"url"`
	Headers []string `json:"headers"`
}

func loadWorkspacePolicy(path string, roots []string) (workspacePolicy, error) {
	if path == "" {
		return nil, nil
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return nil, err
	}
	for _, root := range roots {
		rel, e := filepath.Rel(root, path)
		if e == nil && (rel == "." || filepath.IsLocal(rel)) {
			return nil, errors.New("节点配置授权文件必须位于共享工作区之外")
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var policy workspacePolicy
	if err := readConfigJSON(f, 64<<10, &policy); err != nil {
		return nil, err
	}
	for root, refs := range policy {
		if !slices.Contains(roots, root) {
			return nil, errors.New("配置授权目录必须与 --workspace 的规范绝对路径相同")
		}
		for id, endpoint := range refs {
			u, err := url.Parse(endpoint)
			if id == "" || err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "::1") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
				return nil, errors.New("MCP 映射需要资源 ID 和本机回环 HTTP 地址")
			}
		}
	}
	return policy, nil
}
func readConfigJSON(r io.Reader, max int64, v any) error {
	data, err := io.ReadAll(io.LimitReader(r, max+1))
	if err != nil || int64(len(data)) > max {
		return errors.New("配置读取失败或超出大小限制")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err = d.Decode(v); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("配置包含额外数据")
	}
	return nil
}
func currentTurnConfig(ctx context.Context, cfg nodeConfig, workspace, driver string, refs map[string]string) (turnConfig, error) {
	var result turnConfig
	u, err := url.Parse(cfg.Server)
	if err != nil {
		return result, err
	}
	endpoint := u.JoinPath("api", "remote", "v1", "devices", cfg.DeviceID, "workspaces", workspace, "config", "current")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return result, err
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	client := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return result, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return result, errors.New("无法读取授权版本")
	}
	var body struct {
		Version json.RawMessage `json:"version"`
	}
	if err = readConfigJSON(res.Body, 512<<10, &body); err != nil {
		return result, err
	}
	if string(body.Version) == "null" {
		return result, nil
	}
	var v struct {
		ID        string              `json:"id"`
		Created   string              `json:"created_at"`
		Resources []workspaceResource `json:"resources"`
	}
	if err := readConfigJSON(bytes.NewReader(body.Version), 512<<10, &v); err != nil || !remoteSessionID.MatchString(v.ID) || v.Resources == nil || len(v.Resources) > 32 {
		return result, errors.New("版本内容无效")
	}
	result.version = v.ID
	var text []workspaceResource
	for _, r := range v.Resources {
		switch r.Kind {
		case "skill", "rule", "expert":
			text = append(text, r)
		case "mcp":
			endpoint, ok := refs[r.ID]
			if !ok || driver != "workbuddy" {
				return result, errors.New("MCP 未在此工作区授权或运行时不支持 HTTP MCP")
			}
			result.servers = append(result.servers, acpHTTPServer{"http", "sahayi-" + stableID(r.ID), endpoint, []string{}})
		default:
			return result, errors.New("未知配置资源")
		}
	}
	if len(text) > 0 {
		b, _ := json.Marshal(text)
		result.instructions = "Apply the following workspace expert roles, skills and rules in this turn. Runtime permissions remain in force.\n" + strings.TrimSpace(string(b)) + "\n"
	}
	return result, nil
}
