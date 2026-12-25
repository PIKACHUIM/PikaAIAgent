package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestToolsOffline(t *testing.T) {
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return toolsPage(cx, appState{language: "zh-CN"}, func(appState) (*APIClient, error) { return nil, &url.Error{Op: "Get", Err: http.ErrHandlerTimeout} })
	}, nsgotest.Size(390, 2000))
	for _, section := range []string{"team", "run", "auto", "market"} {
		app.WaitFor("id:"+section+"-feedback >> text:无法连接服务器，请检查网络后刷新核对。", 3*time.Second)
	}
}

func TestToolsUnsupportedDoesNotBlockTeams(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == toolTeams {
			fmt.Fprint(w, `{"teams":[{"id":"ok","name":"OK"}]}`)
			return
		}
		http.Error(w, "unsupported", 501)
	}))
	defer server.Close()
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return toolsPage(cx, appState{language: "zh-CN"}, func(appState) (*APIClient, error) { return NewAPIClient(server.URL, "token") })
	}, nsgotest.Size(390, 2000))
	app.WaitFor("id:team-ok", 3*time.Second)
	for _, section := range []string{"run", "auto", "market"} {
		app.WaitFor("id:"+section+"-feedback >> text:服务端不支持此操作或记录不存在", 3*time.Second)
	}
}

func TestToolsWorkbench(t *testing.T) {
	var mu sync.Mutex
	counts := map[string]int{}
	writes := []struct{ key, body string }{
		{"POST /api/agents/teams", `{"name":"Demo"}`},
		{"POST /api/agents/teams/t/run", `{"goal":"Summarize","model":"lead","worker_model":"worker","async":true}`},
		{"POST /api/agents/runs/r/cancel", ""},
		{"POST /api/automations", `{"name":"Daily","prompt":"Report","schedule_cron":"0 9 * * *"}`},
		{"PATCH /api/automations/a", `{"enabled":false}`},
		{"DELETE /api/automations/a", ""},
		{"POST /api/skills/marketplace/install", `{"id":"demo","version":"1","confirm":true}`},
		{"PATCH /api/skills/marketplace/install/i", `{"enabled":false}`},
		{"DELETE /api/skills/marketplace/install/i", ""},
	}
	index := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer token" {
			t.Error("missing token")
		}
		key := r.Method + " " + r.URL.Path
		counts[key]++
		if r.Method != "GET" {
			if index >= len(writes) || writes[index].key != key {
				t.Errorf("unexpected write %s", key)
				http.Error(w, "unexpected", 400)
				return
			}
			if body := writes[index].body; body != "" {
				var got, want map[string]any
				if json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(body), &want) != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("%s got %v want %s", key, got, body)
				}
			}
			index++
			fmt.Fprint(w, `{"ok":true}`)
			return
		}
		switch r.URL.Path {
		case "/api/agents/teams":
			if index == 0 {
				fmt.Fprint(w, `{"teams":[{"id":"ready","name":"Ready"}]}`)
			} else {
				fmt.Fprint(w, `{"teams":[{"id":"t","name":"Demo"}],"default_roles":[{"name":"Manager"}]}`)
			}
		case "/api/agents/runs":
			if index < 2 {
				fmt.Fprint(w, `{"runs":[]}`)
			} else if index == 2 {
				fmt.Fprint(w, `{"runs":[{"id":"r","goal":"Summarize","status":"running"}]}`)
			} else {
				fmt.Fprint(w, `{"runs":[{"id":"r","goal":"Summarize","status":"canceled"}]}`)
			}
		case "/api/agents/runs/r/usage":
			fmt.Fprint(w, `{"usage":[{"model":"lead","request_tokens":3,"response_tokens":8,"cost_micros":4}]}`)
		case "/api/agents/runs/r/artifacts":
			fmt.Fprint(w, `{"artifacts":[{"id":"summary","name":"summary.md"}]}`)
		case "/api/agents/runs/r/artifacts/summary":
			fmt.Fprint(w, "# Summary")
		case "/api/automations":
			if index == 4 || index == 5 {
				fmt.Fprintf(w, `{"automations":[{"id":"a","name":"Daily","enabled":%d,"schedule_cron":"0 9 * * *"}]}`, 5-index)
			} else {
				fmt.Fprint(w, `{"automations":[]}`)
			}
		case "/api/skills/marketplace":
			extra := ""
			if index == 7 || index == 8 {
				extra = fmt.Sprintf(`,"install_id":"i","enabled":%t`, index == 7)
			}
			fmt.Fprintf(w, `{"entries":[{"id":"demo","name":"Skill","version":"1","permissions":["read"]%s}]}`, extra)
		default:
			t.Errorf("unknown %s", key)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return toolsPage(cx, appState{language: "zh-CN"}, func(appState) (*APIClient, error) { return NewAPIClient(server.URL, "token") })
	}, nsgotest.Size(390, 3000))
	wait := func(selector string) { app.WaitFor(selector, 3*time.Second) }
	press := func(id string) { wait("id:" + id); app.Press("id:" + id) }
	confirm := func(id, section string) { press(id); press(section + "-confirm") }
	wait("text:权限：read")
	wait("id:team-ready")
	app.Type("id:team-name", "Demo")
	press("team-create")
	press("team-back")
	mu.Lock()
	if index != 0 {
		t.Error("write before confirmation")
	}
	mu.Unlock()
	confirm("team-create", "team")
	press("team-t")
	app.Type("id:team-owner", "lead")
	app.Type("id:team-workers", "worker")
	app.Type("id:run-prompt", "Summarize")
	confirm("run-start", "run")
	press("usage-r")
	wait("text:lead · 3 → 8 tokens · 4 micros")
	press("artifacts-r")
	press("artifact-r-summary")
	wait("text:# Summary")
	confirm("cancel-r", "run")
	wait("text:Summarize · canceled · r")
	app.Type("id:auto-name", "Daily")
	app.Type("id:auto-prompt", "Report")
	confirm("auto-create", "auto")
	confirm("auto-toggle-a", "auto")
	wait("text:启用")
	confirm("auto-delete-a", "auto")
	wait("text:暂无记录")
	confirm("market-demo@1", "market")
	wait("id:uninstall-demo")
	confirm("market-demo@1", "market")
	wait("text:启用")
	confirm("uninstall-demo", "market")
	wait("text:安装")
	mu.Lock()
	defer mu.Unlock()
	if index != len(writes) {
		t.Errorf("only %d writes", index)
	}
	for path, want := range map[string]int{toolTeams: 2, toolRuns: 3, toolAutos: 4, toolMarket: 4} {
		if got := counts["GET "+path]; got != want {
			t.Errorf("%s loaded %d times, want %d", path, got, want)
		}
	}
}
