package main

import (
	"fmt"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
	"path"
	"sahayiai/remote/manager"
	"strings"
)

// A mounted panel is scoped to one manager. File contents never share the
// cloud chat draft, and changing manager discards the old selection.
func workspacePanel(cx *core.Scope, s appState, state *core.Signal[appState], _ func(func(appState) (appState, error)), call func(appState, manager.Request) (manager.Result, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	dir := core.NewSignal(cx, ".")
	file := core.NewSignal(cx, "")
	draft := core.NewSignal(cx, "")
	revision := core.NewSignal(cx, "")
	entries := core.NewSignalFunc(cx, []manager.FileEntry(nil), func(a, b []manager.FileEntry) bool { return false })
	status := core.NewSignal(cx, "")
	busy := core.NewSignal(cx, false)
	confirm := core.NewSignal(cx, false)
	load := func(action, target string) {
		if busy.GetUntracked() {
			return
		}
		req := manager.Request{ManagerID: s.managerID, Action: action, Path: target, Mode: s.mode}
		if action == "file.write" {
			req.Text = draft.GetUntracked()
			req.Revision = revision.GetUntracked()
		}
		busy.Set(true)
		confirm.Set(false)
		status.Set(label("正在同步…", "Syncing…"))
		go func() {
			out, err := call(s, req)
			cx.Post(func() {
				cur := state.GetUntracked()
				if cur.deviceID != s.deviceID || cur.managerID != s.managerID || cur.token != s.token {
					return
				}
				busy.Set(false)
				status.Set("")
				if err != nil {
					if strings.Contains(err.Error(), "conflict") {
						status.Set(label("文件已在其他地方修改，未覆盖。请先复制本地草稿，再重新打开文件。", "File changed elsewhere. Copy your draft before reloading."))
					} else {
						status.Set(err.Error())
					}
					return
				}
				switch action {
				case "file.list":
					dir.Set(target)
					entries.Set(out.Entries)
					file.Set("")
					draft.Set("")
					revision.Set("")
					if out.Limited {
						status.Set(label("仅显示前 128 项", "Showing first 128 entries"))
					} else if len(out.Entries) == 0 {
						status.Set(label("空目录", "Empty directory"))
					}
				case "file.read":
					file.Set(target)
					draft.Set(out.Text)
					revision.Set(out.Revision)
				case "file.write":
					revision.Set(out.Revision)
					status.Set(label("已保存", "Saved"))
				}
			})
		}()
	}
	return panel(label("工作区文件", "Workspace files"), core.Dynamic(func(*core.Scope) core.Node {
		folder := dir.Get()
		opened := file.Get()
		nodes := []core.Node{core.Text{Content: folder, Style: mutedStyle()}, button(label("读取目录", "Load directory"), "workspace-load", ui.ButtonSecondary, func() { load("file.list", folder) })}
		if folder != "." {
			nodes = append(nodes, button(label("上一级", "Parent directory"), "workspace-parent", ui.ButtonGhost, func() { load("file.list", path.Dir(folder)) }))
		}
		if v := status.Get(); v != "" {
			nodes = append(nodes, core.Text{Content: v})
		}
		if opened != "" {
			nodes = append(nodes, core.Text{Content: opened})
			if managerHasCapability(s.managers, s.managerID, "file.write") && (s.mode == modeAcceptEdits || s.mode == modeAlwaysAsk) {
				nodes = append(nodes, ui.Input{Label: opened, TestID: "workspace-editor", Multiline: true, Value: draft.Get, OnChange: func(v string) { draft.Set(v); confirm.Set(false) }, Style: core.Style{Height: core.Pt(280), Width: core.Pct(100)}})
				if confirm.Get() {
					nodes = append(nodes, button(label("确认覆盖：", "Confirm save: ")+opened, "workspace-confirm", ui.ButtonPrimary, func() { load("file.write", opened) }), button(label("取消", "Cancel"), "workspace-cancel", ui.ButtonGhost, func() { confirm.Set(false) }))
				} else {
					nodes = append(nodes, button(label("保存更改", "Save changes"), "workspace-save", ui.ButtonSecondary, func() { confirm.Set(true) }))
				}
			} else {
				nodes = append(nodes, core.Text{Content: draft.Get()})
			}
		}
		for i, e := range entries.Get() {
			name := e.Name
			action := "file.read"
			if e.Directory {
				name += "/"
				action = "file.list"
			}
			nodes = append(nodes, button(name, fmt.Sprintf("file-%d", i), ui.ButtonGhost, func() { load(action, path.Join(folder, e.Name)) }))
		}
		return vstack(core.Style{Gap: 8}, nodes...)
	}))
}
