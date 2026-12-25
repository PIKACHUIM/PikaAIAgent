package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf16"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

type integrationApproval struct {
	ID          string `json:"id"`
	ActorUserID string `json:"actor_user_id"`
	Provider    string `json:"provider"`
	Resource    string `json:"resource"`
	Action      string `json:"action"`
	Target      string `json:"target"`
	State       string `json:"state"`
	ExpiresAt   string `json:"expires_at"`
	Parameters  string `json:"parameters_json"`
}

func projectsPage(cx *core.Scope, s appState, client func(appState) (*APIClient, error)) core.Node {
	api, err := client(s)
	if err != nil {
		return notice("集成客户端不可用："+err.Error(), true)
	}
	resource, account, project, state := core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, "open")
	issueTitle, issueBody := core.NewSignal(cx, ""), core.NewSignal(cx, "")
	pullTitle, pullBody, pullHead, pullBase := core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, "")
	deploymentID := core.NewSignal(cx, "")
	result := core.NewSignal(cx, "请填写资源并选择读取动作；服务端策略会再次授权。")
	approvals := core.NewSignalFunc(cx, []integrationApproval(nil), func(a, b []integrationApproval) bool { return false })
	busy := core.NewSignal(cx, false)
	call := func(label, method, path string, body, dst any, done func()) {
		if busy.GetUntracked() {
			return
		}
		busy.Set(true)
		go func() {
			err := integrationRequest(context.Background(), api, method, path, body, dst)
			cx.Post(func() {
				busy.Set(false)
				if err != nil {
					result.Set(label + "：" + err.Error())
					return
				}
				if done != nil {
					done()
				}
			})
		}()
	}
	load := func(path string) {
		var payload struct {
			Data json.RawMessage `json:"data"`
		}
		call("读取失败", http.MethodGet, path, nil, &payload, func() {
			var value any
			if err := json.Unmarshal(payload.Data, &value); err != nil {
				result.Set("读取失败：响应格式无效")
				return
			}
			b, _ := json.MarshalIndent(value, "", "  ")
			result.Set(string(b))
		})
	}
	refresh := func() {
		var payload struct {
			Approvals []integrationApproval `json:"approvals"`
		}
		call("审批列表失败", http.MethodGet, "/api/integrations/approvals", nil, &payload, func() { approvals.Set(payload.Approvals) })
	}
	read := func(title, id, action string) core.Node {
		return button(title, id, ui.ButtonSecondary, func() {
			r, a, p := strings.TrimSpace(resource.GetUntracked()), strings.TrimSpace(account.GetUntracked()), strings.TrimSpace(project.GetUntracked())
			switch action {
			case "github:repo.read", "github:issues.read", "github:pulls.read", "github:ci.read":
				parts := strings.Split(r, "/")
				if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
					result.Set("请输入 owner/repository")
					return
				}
				path := "/api/integrations/github/repos/" + url.PathEscape(parts[0]) + "/" + url.PathEscape(parts[1])
				if action == "github:issues.read" || action == "github:pulls.read" {
					name := "issues"
					if action == "github:pulls.read" {
						name = "pulls"
					}
					path += "/" + name + "?state=" + url.QueryEscape(state.GetUntracked())
				} else if action == "github:ci.read" {
					path += "/ci"
				}
				load(path)
			case "cloudflare:projects.read":
				if a == "" {
					result.Set("请输入 32 位 Cloudflare account ID")
					return
				}
				load("/api/integrations/cloudflare/accounts/" + url.PathEscape(a) + "/projects")
			case "cloudflare:deployments.read":
				if a == "" || p == "" {
					result.Set("请输入 account ID 和 project slug")
					return
				}
				load("/api/integrations/cloudflare/accounts/" + url.PathEscape(a) + "/projects/" + url.PathEscape(p) + "/deployments")
			}
		})
	}
	github := panel("GitHub 仓库 · PR · Issue · CI", field("owner/repository", "integration-repository", resource.Get, resource.Set, "owner/repository", false), hstack(core.Style{Gap: 8, Wrap: core.Wrap}, read("仓库", "integration-github-repo", "github:repo.read"), read("Issues", "integration-github-issues", "github:issues.read"), read("Pull requests", "integration-github-pulls", "github:pulls.read"), read("CI runs", "integration-github-ci", "github:ci.read")), ui.ToggleGroup{Label: "Issue / PR 状态", TestID: "integration-state", Children: []core.Node{
		ui.ToggleButton{Text: "open", TestID: "integration-open", On: func() bool { return state.Get() == "open" }, OnChange: func(v bool) {
			if v {
				state.Set("open")
			}
		}},
		ui.ToggleButton{Text: "closed", TestID: "integration-closed", On: func() bool { return state.Get() == "closed" }, OnChange: func(v bool) {
			if v {
				state.Set("closed")
			}
		}},
		ui.ToggleButton{Text: "all", TestID: "integration-all", On: func() bool { return state.Get() == "all" }, OnChange: func(v bool) {
			if v {
				state.Set("all")
			}
		}},
	}},
		field("Issue 标题", "integration-issue-title", issueTitle.Get, issueTitle.Set, "必填，最多 256 字符", false),
		field("Issue 正文", "integration-issue-body", issueBody.Get, issueBody.Set, "可选", false),
		button("申请创建 Issue", "integration-create-issue", ui.ButtonPrimary, func() {
			r := strings.TrimSpace(resource.GetUntracked())
			title := strings.TrimSpace(issueTitle.GetUntracked())
			if strings.Count(r, "/") != 1 || title == "" || len(utf16.Encode([]rune(title))) > 256 {
				result.Set("请输入 owner/repository 和 1-256 字符标题")
				return
			}
			input := map[string]any{"provider": "github", "resource": r, "action": "github:issues.create", "target": r + "/issues", "parameters": map[string]any{"title": title, "body": issueBody.GetUntracked()}, "mode": "always_ask"}
			var out any
			call("创建审批失败", http.MethodPost, "/api/integrations/approvals", input, &out, func() { b, _ := json.MarshalIndent(out, "", "  "); result.Set(string(b)); refresh() })
		}),
		field("PR 标题", "integration-pr-title", pullTitle.Get, pullTitle.Set, "必填，最多 256 字符", false),
		field("PR 正文", "integration-pr-body", pullBody.Get, pullBody.Set, "可选", false),
		field("PR head 分支", "integration-pr-head", pullHead.Get, pullHead.Set, "必填", false),
		field("PR base 分支", "integration-pr-base", pullBase.Get, pullBase.Set, "必填", false),
		button("申请创建 Pull Request", "integration-create-pr", ui.ButtonPrimary, func() {
			r := strings.TrimSpace(resource.GetUntracked())
			title := strings.TrimSpace(pullTitle.GetUntracked())
			head := strings.TrimSpace(pullHead.GetUntracked())
			base := strings.TrimSpace(pullBase.GetUntracked())
			if strings.Count(r, "/") != 1 || title == "" || len(utf16.Encode([]rune(title))) > 256 || head == "" || base == "" {
				result.Set("请填写仓库、1-256 字符标题及 head/base 分支")
				return
			}
			input := map[string]any{"provider": "github", "resource": r, "action": "github:pulls.create", "target": r + "/pulls", "parameters": map[string]any{"title": title, "body": pullBody.GetUntracked(), "head": head, "base": base}, "mode": "always_ask"}
			var out any
			call("创建审批失败", http.MethodPost, "/api/integrations/approvals", input, &out, func() { b, _ := json.MarshalIndent(out, "", "  "); result.Set(string(b)); refresh() })
		}),
	)
	submitPagesAction := func(action, operation string) {
		a := strings.TrimSpace(account.GetUntracked())
		p := strings.TrimSpace(project.GetUntracked())
		id := strings.TrimSpace(deploymentID.GetUntracked())
		if a == "" || p == "" || id == "" || strings.Contains(id, "/") {
			result.Set("请填写 account ID、project slug 和部署 ID")
			return
		}
		resource := a + "/" + p
		target := resource + "/" + id
		input := map[string]any{"provider": "cloudflare", "resource": resource, "action": action, "target": target, "parameters": map[string]any{}, "mode": "always_ask"}
		var out any
		call("创建审批失败", http.MethodPost, "/api/integrations/approvals", input, &out, func() { b, _ := json.MarshalIndent(out, "", "  "); result.Set(string(b)); refresh() })
		_ = operation
	}
	cloudflare := panel("Cloudflare Pages", field("Account ID", "integration-account", account.Get, account.Set, "32 位 account ID", false), field("Project slug", "integration-project", project.Get, project.Set, "project-name", false), hstack(core.Style{Gap: 8}, read("Pages 项目", "integration-pages-projects", "cloudflare:projects.read"), read("部署", "integration-pages-deployments", "cloudflare:deployments.read")), field("部署 ID", "integration-deployment-id", deploymentID.Get, deploymentID.Set, "部署列表中的 ID", false),
		button("申请重试部署", "integration-retry-deployment", ui.ButtonSecondary, func() { submitPagesAction("cloudflare:deployments.retry", "retry") }),
		button("申请回滚部署", "integration-rollback-deployment", ui.ButtonSecondary, func() { submitPagesAction("cloudflare:deployments.rollback", "rollback") }),
		core.Text{Content: "部署操作需管理员审批，之后由发起人本人确认；不会直接调用外部服务。", Style: mutedStyle()})
	approvalPanel := panel("受控写入与审批", core.Text{Content: "写入受服务端策略约束，需管理员审核，并由发起人本人确认执行。", Style: mutedStyle()}, button("刷新审批", "integration-refresh-approvals", ui.ButtonSecondary, refresh), core.Dynamic(func(*core.Scope) core.Node {
		rows := approvals.Get()
		nodes := []core.Node{}
		for _, current := range rows {
			item := current
			actions := []core.Node{}
			if s.user.Role == "admin" && item.State == "pending" && item.ActorUserID != s.user.ID {
				for _, decision := range []string{"approved", "rejected"} {
					d := decision
					title := "批准"
					if d == "rejected" {
						title = "拒绝"
					}
					actions = append(actions, button(title, "integration-"+d+"-"+safeID(item.ID), ui.ButtonSecondary, func() {
						var out any
						path := "/api/integrations/approvals/" + url.PathEscape(item.ID) + "/review"
						call("审核失败", http.MethodPost, path, map[string]string{"decision": d}, &out, func() { result.Set("审核完成：" + d); refresh() })
					}))
				}
			} else if item.ActorUserID == s.user.ID && item.State == "approved" {
				actions = append(actions, button("本人确认执行", "integration-execute-"+safeID(item.ID), ui.ButtonPrimary, func() {
					var out any
					path := "/api/integrations/approvals/" + url.PathEscape(item.ID) + "/execute"
					call("执行失败", http.MethodPost, path, map[string]string{"mode": "always_ask"}, &out, func() { b, _ := json.MarshalIndent(out, "", "  "); result.Set(string(b)); refresh() })
				}))
			}
			nodes = append(nodes, panel(item.Provider+" · "+item.Action,
				core.Text{Content: "发起人：" + item.ActorUserID + " · " + item.State + " · " + item.ExpiresAt, Style: mutedStyle()},
				core.Text{Content: item.Resource + " → " + item.Target},
				core.Text{Content: item.Parameters},
				hstack(core.Style{Gap: 6}, actions...)))
		}
		if len(nodes) == 0 {
			nodes = append(nodes, core.Text{Content: "暂无审批记录", Style: mutedStyle()})
		}
		return vstack(core.Style{Gap: 8}, nodes...)
	}))
	return vstack(core.Style{FlexGrow: 1, Gap: 14}, github, cloudflare, approvalPanel, panel("结果 / 错误", core.Dynamic(func(*core.Scope) core.Node { return core.Text{Content: result.Get(), Style: core.Style{FontSize: 12}} })))
}

func integrationRequest(ctx context.Context, api *APIClient, method, path string, body, dst any) error {
	if api == nil {
		return errors.New("请先登录")
	}
	clean := strings.SplitN(path, "?", 2)[0]
	parts := strings.Split(clean, "/")
	allowed := method == http.MethodGet && clean == "/api/integrations/approvals" || method == http.MethodPost && clean == "/api/integrations/approvals"
	if method == http.MethodGet && len(parts) == 7 && parts[1] == "api" && parts[2] == "integrations" && parts[3] == "github" && parts[4] == "repos" && parts[5] != "" && parts[6] != "" {
		allowed = true
	}
	if method == http.MethodGet && len(parts) == 8 && parts[1] == "api" && parts[2] == "integrations" && parts[3] == "github" && parts[4] == "repos" && parts[5] != "" && parts[6] != "" && (parts[7] == "issues" || parts[7] == "pulls" || parts[7] == "ci") {
		allowed = true
	}
	if method == http.MethodGet && len(parts) == 7 && parts[1] == "api" && parts[2] == "integrations" && parts[3] == "cloudflare" && parts[4] == "accounts" && parts[5] != "" && parts[6] == "projects" {
		allowed = true
	}
	if method == http.MethodGet && len(parts) == 9 && parts[1] == "api" && parts[2] == "integrations" && parts[3] == "cloudflare" && parts[4] == "accounts" && parts[5] != "" && parts[6] == "projects" && parts[7] != "" && parts[8] == "deployments" {
		allowed = true
	}
	if method == http.MethodPost && strings.HasPrefix(clean, "/api/integrations/approvals/") && (strings.HasSuffix(clean, "/review") || strings.HasSuffix(clean, "/execute")) {
		allowed = true
	}
	if !allowed {
		return fmt.Errorf("不支持的集成端点")
	}
	endpoint, err := api.endpoint(path)
	if err != nil {
		return err
	}
	var reader *strings.Reader = strings.NewReader("")
	if body != nil {
		b, e := json.Marshal(body)
		if e != nil {
			return e
		}
		reader = strings.NewReader(string(b))
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if strings.TrimSpace(api.token) == "" {
		return errors.New("请先登录")
	}
	req.Header.Set("Authorization", "Bearer "+api.token)
	resp, err := api.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return responseError(resp)
	}
	if dst != nil {
		return json.NewDecoder(resp.Body).Decode(dst)
	}
	return nil
}
