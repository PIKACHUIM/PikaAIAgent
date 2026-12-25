package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

const (
	toolTeams  = "/api/agents/teams"
	toolRuns   = "/api/agents/runs"
	toolAutos  = "/api/automations"
	toolMarket = "/api/skills/marketplace"
)

type toolItem struct{ ID, Name string }
type toolRun struct{ ID, Goal, Status string }
type toolAutomation struct {
	toolItem
	Cron    string `json:"schedule_cron"`
	Enabled int
}
type marketplaceEntry struct {
	toolItem
	Kind, Description, Version, Publisher, License string
	Permissions                                    []string
	InstallID                                      string `json:"install_id"`
	Enabled                                        bool
}
type toolUsage struct {
	Model  string
	Input  int64 `json:"request_tokens"`
	Output int64 `json:"response_tokens"`
	Cost   int64 `json:"cost_micros"`
}
type toolConfirmation struct {
	message string
	submit  func()
}

// Each independently loaded list owns its request lock, feedback and confirmation.
type toolSection struct {
	cx      *core.Scope
	state   appState
	client  func(appState) (*APIClient, error)
	status  *core.Signal[string]
	pending *core.Signal[*toolConfirmation]
	busy    bool
	id      string
}

func (p *toolSection) label(zh, en string) string { return localized(p.state, zh, en) }
func (p *toolSection) feedback() core.Node {
	return core.Dynamic(func(*core.Scope) core.Node {
		if c := p.pending.Get(); c != nil {
			return vstack(core.Style{Gap: 6}, core.Text{Content: c.message}, button(p.label("确认执行", "Confirm"), p.id+"-confirm", ui.ButtonPrimary, func() {
				if p.pending.GetUntracked() == c {
					p.pending.Set(nil)
					c.submit()
				}
			}), button(p.label("返回", "Back"), p.id+"-back", ui.ButtonGhost, func() { p.pending.Set(nil) }))
		}
		return core.View{TestID: p.id + "-feedback", Children: []core.Node{core.Text{Content: p.status.Get(), Style: mutedStyle()}}}
	})
}
func (p *toolSection) input(zh, en, id string, sig *core.Signal[string]) core.Node {
	return field(p.label(zh, en), id, sig.Get, func(v string) { p.pending.Set(nil); sig.Set(v) }, "", false)
}
func (p *toolSection) write(message, method, path string, body any, refresh func()) {
	if p.busy {
		return
	}
	p.pending.Set(&toolConfirmation{message, func() { p.call(method, path, body, nil, refresh) }})
}
func (p *toolSection) call(method, path string, body, dst any, done func()) {
	if p.busy {
		return
	}
	p.busy = true
	p.pending.Set(nil)
	p.status.Set(p.label("正在同步…", "Syncing…"))
	go func() {
		api, err := p.client(p.state)
		if err == nil {
			if text, ok := dst.(*string); ok {
				*text, err = api.toolArtifact(path)
			} else {
				err = api.request(context.Background(), method, path, body, true, dst)
			}
		}
		p.cx.Post(func() {
			p.busy = false
			if err != nil {
				var network *url.Error
				switch {
				case costPreviewUnsupported(err) || strings.Contains(err.Error(), "unsupported"):
					p.status.Set(p.label("服务端不支持此操作或记录不存在", "Unsupported operation or missing record"))
				case errors.As(err, &network):
					p.status.Set(p.label("无法连接服务器，请检查网络后刷新核对。", "Offline. Check the connection and refresh."))
				default:
					p.status.Set(err.Error())
				}
				return
			}
			p.status.Set(p.label("已更新", "Updated"))
			done()
		})
	}()
}

// The artifact endpoint returns Markdown bytes, not the JSON envelope used elsewhere.
func (api *APIClient) toolArtifact(path string) (string, error) {
	endpoint, err := api.endpoint(path)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(api.token) == "" {
		return "", errors.New("请先登录")
	}
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+api.token)
	resp, err := api.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", responseError(resp)
	}
	const limit = 2 << 20
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if len(b) > limit {
		return "", errors.New("产物超过 2 MiB，无法预览")
	}
	return string(b), err
}
func toolID(id string) bool {
	return strings.TrimSpace(id) != "" && id != "." && id != ".." && !strings.ContainsAny(id, "/\\?#%")
}

func toolsPage(cx *core.Scope, s appState, client func(appState) (*APIClient, error)) core.Node {
	section := func(id string) *toolSection {
		return &toolSection{cx: cx, state: s, client: client, status: core.NewSignal(cx, ""), pending: core.NewSignal(cx, (*toolConfirmation)(nil)), id: id}
	}
	return vstack(core.Style{Gap: 14}, section("team").teams(section("run")), section("auto").automations(), section("market").marketplace())
}

// Only the list subscribes to its data. Mount and explicit refresh initiate reads;
// neither editing a draft nor receiving a response remounts the page.
func toolRows[T any](p *toolSection, path string, render func(T) []core.Node) (core.Node, func()) {
	data := core.NewSignal(p.cx, (*[]T)(nil))
	refresh := func() {
		var result struct{ Teams, Runs, Automations, Entries []T }
		p.call(http.MethodGet, path, nil, &result, func() {
			var rows []T
			switch path {
			case toolTeams:
				rows = result.Teams
			case toolRuns:
				rows = result.Runs
			case toolAutos:
				rows = result.Automations
			case toolMarket:
				rows = result.Entries
			}
			if rows == nil {
				p.status.Set(p.label("服务端响应不兼容", "Incompatible response"))
				return
			}
			data.Set(&rows)
		})
	}
	refresh()
	return core.Dynamic(func(*core.Scope) core.Node {
		nodes := []core.Node{}
		if rows := data.Get(); rows != nil {
			for _, item := range *rows {
				nodes = append(nodes, render(item)...)
			}
			if len(nodes) == 0 {
				return core.Text{Content: p.label("暂无记录", "No records"), Style: mutedStyle()}
			}
		}
		return vstack(core.Style{Gap: 8}, nodes...)
	}), refresh
}
func (p *toolSection) reload(refresh func()) core.Node {
	return button(p.label("刷新", "Refresh"), p.id+"-refresh", ui.ButtonSecondary, refresh)
}
func (p *toolSection) teams(run *toolSection) core.Node {
	l := p.label
	name, leader, worker, goal := core.NewSignal(p.cx, ""), core.NewSignal(p.cx, p.state.model), core.NewSignal(p.cx, p.state.model), core.NewSignal(p.cx, "")
	selected := core.NewSignal(p.cx, toolItem{})
	teams, refresh := toolRows(p, toolTeams, func(t toolItem) []core.Node {
		if !toolID(t.ID) {
			return nil
		}
		return []core.Node{button(t.Name, "team-"+t.ID, ui.ButtonGhost, func() { run.pending.Set(nil); selected.Set(t) })}
	})
	create := func() {
		n := strings.TrimSpace(name.GetUntracked())
		if n == "" {
			p.status.Set(l("请输入团队名称", "Enter a team name"))
			return
		}
		p.write(l("使用默认角色创建团队：", "Create with default roles: ")+n, http.MethodPost, toolTeams, map[string]string{"name": n}, refresh)
	}
	runs, refreshRuns := run.runList()
	start := func() {
		team := selected.GetUntracked()
		m, w, g := strings.TrimSpace(leader.GetUntracked()), strings.TrimSpace(worker.GetUntracked()), strings.TrimSpace(goal.GetUntracked())
		if !toolID(team.ID) || g == "" || m == "" || w == "" {
			run.status.Set(l("请选择团队，填写两个模型和目标。", "Select a team and enter both models and a goal."))
			return
		}
		run.write(l("发起云端任务，可能产生费用：", "Start a potentially billable cloud run: ")+team.Name+" · "+m+" / "+w+" · "+g, http.MethodPost, toolTeams+"/"+team.ID+"/run", map[string]any{"model": m, "worker_model": w, "goal": g, "async": true}, refreshRuns)
	}
	return vstack(core.Style{Gap: 14},
		panel(l("团队", "Teams"),
			p.input("团队名称", "Team name", "team-name", name),
			button(l("创建团队", "Create team"), "team-create", ui.ButtonPrimary, create),
			p.feedback(), p.reload(refresh), teams),
		panel(l("团队运行", "Team runs"),
			core.Dynamic(func(*core.Scope) core.Node {
				return core.Text{Content: l("当前团队：", "Selected team: ") + selected.Get().Name}
			}),
			run.input("负责人模型", "Lead model", "team-owner", leader),
			run.input("Worker 模型", "Worker model", "team-workers", worker),
			run.input("任务目标", "Goal", "run-prompt", goal),
			button(l("发起运行", "Start run"), "run-start", ui.ButtonPrimary, start),
			run.feedback(), run.reload(refreshRuns), runs))
}
func (p *toolSection) runList() (core.Node, func()) {
	l := p.label
	var refresh func()
	rows, load := toolRows(p, toolRuns, func(r toolRun) []core.Node {
		if !toolID(r.ID) {
			return nil
		}
		path := toolRuns + "/" + r.ID
		detail := core.NewSignal(p.cx, "")
		files := core.NewSignal(p.cx, (*[]toolItem)(nil))
		usage := func() {
			var out struct{ Usage []toolUsage }
			p.call(http.MethodGet, path+"/usage", nil, &out, func() {
				lines := []string{}
				for _, u := range out.Usage {
					lines = append(lines, fmt.Sprintf("%s · %d → %d tokens · %d micros", u.Model, u.Input, u.Output, u.Cost))
				}
				if len(lines) == 0 {
					lines = append(lines, l("暂无用量", "No usage"))
				}
				detail.Set(strings.Join(lines, "\n"))
			})
		}
		artifacts := func() {
			var out struct{ Artifacts []toolItem }
			p.call(http.MethodGet, path+"/artifacts", nil, &out, func() { files.Set(&out.Artifacts); detail.Set("") })
		}
		nodes := []core.Node{core.Text{Content: r.Goal + " · " + r.Status + " · " + r.ID}, button(l("用量", "Usage"), "usage-"+r.ID, ui.ButtonGhost, usage), button(l("产物", "Artifacts"), "artifacts-"+r.ID, ui.ButtonGhost, artifacts)}
		if r.Status == "running" {
			nodes = append(nodes, button(l("取消运行", "Cancel run"), "cancel-"+r.ID, ui.ButtonSecondary, func() {
				p.write(l("取消运行：", "Cancel run: ")+r.ID, http.MethodPost, path+"/cancel", nil, refresh)
			}))
		}
		return append(nodes, core.Dynamic(func(*core.Scope) core.Node {
			ns := []core.Node{}
			if list := files.Get(); list != nil {
				if len(*list) == 0 {
					ns = append(ns, core.Text{Content: l("暂无产物", "No artifacts")})
				}
				for _, f := range *list {
					if toolID(f.ID) {
						ns = append(ns, button(f.Name, "artifact-"+r.ID+"-"+f.ID, ui.ButtonGhost, func() {
							var text string
							p.call(http.MethodGet, path+"/artifacts/"+f.ID, nil, &text, func() { detail.Set(text) })
						}))
					}
				}
			}
			return vstack(core.Style{Gap: 6}, append(ns, core.Text{Content: detail.Get()})...)
		}))
	})
	refresh = load
	return rows, load
}
func (p *toolSection) toggle(enabled bool) string {
	if enabled {
		return p.label("停用", "Disable")
	}
	return p.label("启用", "Enable")
}
func (p *toolSection) automations() core.Node {
	l := p.label
	name, prompt, cron := core.NewSignal(p.cx, ""), core.NewSignal(p.cx, ""), core.NewSignal(p.cx, "0 9 * * *")
	var refresh func()
	rows, load := toolRows(p, toolAutos, func(a toolAutomation) []core.Node {
		if !toolID(a.ID) {
			return nil
		}
		path := toolAutos + "/" + a.ID
		action := p.toggle(a.Enabled != 0)
		return []core.Node{core.Text{Content: a.Name + " · " + a.Cron}, button(action, "auto-toggle-"+a.ID, ui.ButtonSecondary, func() {
			p.write(action+" · "+a.Name, http.MethodPatch, path, map[string]bool{"enabled": a.Enabled == 0}, refresh)
		}), button(l("删除", "Delete"), "auto-delete-"+a.ID, ui.ButtonGhost, func() {
			p.write(l("删除自动化：", "Delete automation: ")+a.Name, http.MethodDelete, path, nil, refresh)
		})}
	})
	refresh = load
	create := func() {
		n, g, c := strings.TrimSpace(name.GetUntracked()), strings.TrimSpace(prompt.GetUntracked()), strings.TrimSpace(cron.GetUntracked())
		if n == "" || g == "" || c == "" {
			p.status.Set(l("请填写名称、任务和计划", "Enter name, task and schedule"))
			return
		}
		p.write(l("创建自动化：", "Create automation: ")+n+" · "+c+" · "+g, http.MethodPost, toolAutos, map[string]string{"name": n, "prompt": g, "schedule_cron": c}, refresh)
	}
	return panel(l("自动化", "Automations"), p.input("名称", "Name", "auto-name", name), p.input("任务", "Task", "auto-prompt", prompt), p.input("执行计划", "Schedule", "auto-cron", cron), button(l("新增自动化", "Create automation"), "auto-create", ui.ButtonPrimary, create), p.feedback(), p.reload(refresh), rows)
}
func (p *toolSection) marketplace() core.Node {
	l := p.label
	var refresh func()
	rows, load := toolRows(p, toolMarket, func(e marketplaceEntry) []core.Node {
		title := e.Name + " · " + e.Version
		permissions := strings.Join(e.Permissions, ", ")
		if permissions == "" {
			permissions = l("无", "None")
		}
		permissions = l("权限：", "Permissions: ") + permissions
		ns := []core.Node{core.Text{Content: title + " · " + e.Kind}, core.Text{Content: e.Description}, core.Text{Content: e.Publisher + " · " + e.License, Style: mutedStyle()}, core.Text{Content: permissions}}
		path := toolMarket + "/install"
		if e.InstallID == "" {
			return append(ns, button(l("安装", "Install"), "market-"+e.ID+"@"+e.Version, ui.ButtonPrimary, func() {
				p.write(l("安装：", "Install: ")+title+" · "+permissions, http.MethodPost, path, map[string]any{"id": e.ID, "version": e.Version, "confirm": true}, refresh)
			}))
		}
		if !toolID(e.InstallID) {
			return ns
		}
		path += "/" + e.InstallID
		action := p.toggle(e.Enabled)
		return append(ns, button(action, "market-"+e.ID+"@"+e.Version, ui.ButtonSecondary, func() {
			p.write(action+" · "+title, http.MethodPatch, path, map[string]bool{"enabled": !e.Enabled}, refresh)
		}), button(l("卸载", "Uninstall"), "uninstall-"+e.ID, ui.ButtonGhost, func() { p.write(l("卸载：", "Uninstall: ")+title, http.MethodDelete, path, nil, refresh) }))
	})
	refresh = load
	return panel(l("技能市场", "Marketplace"), p.reload(refresh), p.feedback(), rows)
}
