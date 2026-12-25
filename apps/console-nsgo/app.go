// Command console-nsgo is Sahayi's cross-platform native NSGo client.
package main

import (
	"context"
	"errors"
	"fmt"
	"github.com/nsgo-dev/nsgo"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
	"reflect"
	"sahayiai/remote/manager"
	"strings"
)

const (
	pageHome        = "workbench"
	pageSessions    = "sessions"
	pageDevices     = "nodes"
	pageModelHub    = "modelhub"
	pageSettings    = "settings"
	modeAlwaysAsk   = "always_ask"
	modeAcceptEdits = "accept_edits"
	modePlan        = "plan"
	modeAuto        = "auto"
	modeDontAsk     = "dont_ask"
)

type appState struct {
	server, email, password, token string
	user                           User
	loggedIn                       bool
	page                           string
	busy                           bool
	err, notice                    string
	language, appearance, theme    string
	models                         []Model
	model                          string
	devices                        []Device
	deviceID, managerID, sessionID string
	pairingKeys                    map[string]string
	trustedServers                 map[string]bool
	managerModels                  []manager.ModelOption
	pendingProfileID               string
	pendingProfileName             string
	confirmModelSwitch             bool
	confirmChatWithoutPreview      bool
	previewUnsupportedConfirmed    bool
	managers                       []manager.Manifest
	sessions                       []manager.Session
	messages                       []manager.Message
	approvals                      []manager.Approval
	mode                           string
	draft                          string
	cloudMessages                  []ChatMessage
	cost                           *CostPreview
	oidcProviders                  []OIDCProvider
	oidcVerifier                   string
	oidcCode                       string
}

// Root is the application's native UI tree, shared by NSGo Web and native targets.
func main() { nsgo.Run(Root, nsgo.WindowSize(1180, 820)) }

func Root(cx *core.Scope) core.Node {
	state := core.NewSignalFunc(cx, initStyles(cx), func(a, b appState) bool { return reflect.DeepEqual(a, b) })

	setError := func(message string) {
		current := state.GetUntracked()
		current.err, current.notice, current.busy = message, "", false
		state.Set(current)
	}
	setNotice := func(message string) {
		current := state.GetUntracked()
		current.err, current.notice, current.busy = "", message, false
		state.Set(current)
	}
	async := func(work func(appState) (appState, error)) {
		current := state.GetUntracked()
		if current.busy {
			return
		}
		current.busy, current.err, current.notice = true, "", ""
		state.Set(current)
		go func(snapshot appState) {
			result, err := work(snapshot)
			cx.Post(func() {
				latest := state.GetUntracked()
				if !latest.busy || latest.token != snapshot.token || latest.server != snapshot.server {
					return
				}
				if latest.deviceID != snapshot.deviceID || latest.managerID != snapshot.managerID || latest.page != snapshot.page {
					latest.busy = false
					state.Set(latest)
					return
				}
				if err != nil {
					latest.busy = false
					latest.err = err.Error()
					latest.notice = ""
					state.Set(latest)
					return
				}
				result.busy = false
				state.Set(result)
			})
		}(current)
	}
	client := func(s appState) (*APIClient, error) {
		api, err := NewAPIClient(s.server, s.token)
		if err != nil {
			return nil, err
		}
		return api, nil
	}
	remoteCall := func(s appState, request manager.Request) (manager.Result, error) {
		if request.Action != "manager.list" && strings.TrimSpace(request.ManagerID) == "" {
			return manager.Result{}, errors.New("请先发现并选择一个管理客户端")
		}
		if s.deviceID == "" {
			return manager.Result{}, errors.New("请先选择一个在线节点")
		}
		request.PairingKey = s.pairingKeys[s.deviceID]
		request.TrustRelay = strings.TrimSpace(request.PairingKey) == "" && s.trustedServers[s.deviceID]
		if strings.TrimSpace(request.PairingKey) == "" && !request.TrustRelay {
			return manager.Result{}, errors.New("请先为当前节点输入端到端配对密钥，或在节点设置中明确选择信任服务器（将降低隐私保护）")
		}
		api, err := client(s)
		if err != nil {
			return manager.Result{}, err
		}
		if request.Action != "manager.list" && !managerHasCapability(s.managers, request.ManagerID, request.Action) {
			return manager.Result{}, fmt.Errorf("当前管理器未声明 %s 能力", request.Action)
		}
		result, err := manager.Call(context.Background(), api.baseURL, s.token, s.deviceID, request)
		if err != nil {
			return manager.Result{}, err
		}
		if result.Error != "" {
			return manager.Result{}, errors.New(result.Error)
		}
		return result, nil
	}
	refreshRemote := func(s appState) (appState, error) {
		result, err := remoteCall(s, manager.Request{Action: "manager.list"})
		if err != nil {
			return s, err
		}
		s.managers, s.sessions, s.messages, s.approvals = result.Managers, nil, nil, nil
		s.sessionID, s.managerModels = "", nil
		if len(s.managers) == 0 {
			s.managerID, s.sessionID = "", ""
			return s, nil
		}
		found := false
		for _, item := range s.managers {
			if item.ID == s.managerID {
				found = true
				break
			}
		}
		if !found {
			s.managerID = s.managers[0].ID
		}
		if !found || !managerHasCapability(s.managers, s.managerID, "model.list") {
			s.managerModels = nil
		}
		if !found || !managerHasCapability(s.managers, s.managerID, "session.list") {
			s.sessions = nil
		}
		if managerHasCapability(s.managers, s.managerID, "model.list") {
			listed, err := remoteCall(s, manager.Request{Action: "model.list", ManagerID: s.managerID})
			if err != nil {
				return s, err
			}
			s.managerModels = listed.Models
		}
		if managerHasCapability(s.managers, s.managerID, "session.list") {
			listed, err := remoteCall(s, manager.Request{Action: "session.list", ManagerID: s.managerID})
			if err != nil {
				return s, err
			}
			s.sessions = listed.Sessions
		}
		s.notice = fmt.Sprintf(localized(s, "已发现 %d 个管理客户端", "Discovered %d managers"), len(s.managers))
		return s, nil
	}

	return core.Dynamic(func(cx *core.Scope) core.Node {
		s := state.Get()
		if !s.loggedIn {
			return loginPage(cx, s, state, async, setError, client)
		}
		return mainShell(cx, s, state, async, client, remoteCall, refreshRemote, setError, setNotice)
	})
}

func loginPage(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), setError func(string), client func(appState) (*APIClient, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	serverDraft, emailDraft, passwordDraft := core.NewSignal(cx, s.server), core.NewSignal(cx, s.email), core.NewSignal(cx, s.password)
	codeDraft := core.NewSignal(cx, s.oidcCode)
	return core.Scroll{Style: core.Style{Width: core.Pct(100), Height: core.Pct(100), Background: appBackground}, Children: []core.Node{
		vstack(core.Style{Width: core.Pct(100), MinHeight: core.Pt(700), AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, Padding: core.All(24), Background: appBackground, Gap: 18},
			vstack(cardStyle(),
				core.Text{Content: "SAHAYI", Style: core.Style{FontSize: 13, FontWeight: core.FontWeightBold, Color: core.RGB(0x5274b8), LetterSpacing: 2}},
				core.Text{Content: label("继续你的工作", "Continue your work"), Style: core.Style{FontSize: 28, FontWeight: core.FontWeightBold}},
				core.Text{Content: label("登录云端账户以访问模型、节点与工作台。远端管理通过节点连接，与云端聊天分离。", "Sign in to access cloud models and devices. Remote management uses a separate node connection."), Style: mutedStyle()},
				field(label("服务器", "Server"), "server", serverDraft.Get, serverDraft.Set, "https://your-server.example", false),
				field(label("邮箱", "Email"), "email", emailDraft.Get, emailDraft.Set, "name@example.com", false),
				field(label("密码", "Password"), "password", passwordDraft.Get, passwordDraft.Set, "", true),
				button(label("登录", "Sign in"), "signin", ui.ButtonPrimary, func() {
					update(state, func(v *appState) {
						v.server, v.email, v.password = serverDraft.GetUntracked(), emailDraft.GetUntracked(), passwordDraft.GetUntracked()
					})
					async(func(snapshot appState) (appState, error) {
						api, err := client(snapshot)
						if err != nil {
							return snapshot, err
						}
						signedIn, err := api.SignIn(context.Background(), snapshot.email, snapshot.password)
						if err != nil {
							return snapshot, err
						}
						api = api.WithToken(signedIn.AccessToken)
						user, err := api.Me(context.Background())
						if err != nil {
							return snapshot, err
						}
						models, modelErr := api.Models(context.Background())
						models = chatModels(models)
						devices, deviceErr := api.Devices(context.Background())
						snapshot.token, snapshot.user = signedIn.AccessToken, user
						snapshot.loggedIn, snapshot.page = true, pageHome
						snapshot.password = ""
						snapshot.models, snapshot.devices = models, devices
						if len(models) > 0 {
							snapshot.model = models[0].Name
						}
						if modelErr != nil {
							snapshot.err = localized(snapshot, "模型列表加载失败：", "Models could not be loaded: ") + modelErr.Error()
						}
						if deviceErr != nil {
							snapshot.err = localized(snapshot, "节点列表加载失败：", "Devices could not be loaded: ") + deviceErr.Error()
						}
						return snapshot, nil
					})
				}),
				button(label("检查单点登录", "Check single sign-on"), "oidc-config", ui.ButtonSecondary, func() {
					update(state, func(v *appState) { v.server = serverDraft.GetUntracked() })
					async(func(snapshot appState) (appState, error) {
						api, err := client(snapshot)
						if err != nil {
							return snapshot, err
						}
						config, err := api.OIDC(context.Background())
						if err != nil {
							return snapshot, err
						}
						if config.Enabled {
							snapshot.oidcProviders = config.Providers
						} else {
							snapshot.oidcProviders = nil
						}
						return snapshot, nil
					})
				}),
				core.Dynamic(func(*core.Scope) core.Node {
					current := state.Get()
					if len(current.oidcProviders) == 0 {
						return core.Text{Content: label("没有可用的 OIDC Provider，或尚未检查。", "No OIDC provider is available, or availability has not been checked."), Style: mutedStyle()}
					}
					providers := make([]core.Node, 0, len(current.oidcProviders))
					for _, provider := range current.oidcProviders {
						provider := provider
						providers = append(providers, button(label("使用 ", "Continue with ")+provider.Name, "oidc-provider-"+safeID(provider.ID), ui.ButtonSecondary, func() {
							verifier, challenge, err := NewPKCE()
							if err != nil {
								setError(err.Error())
								return
							}
							api, err := client(state.GetUntracked())
							if err != nil {
								setError(err.Error())
								return
							}
							startURL, err := api.OIDCStartURL(provider.ID, challenge)
							if err != nil {
								setError(err.Error())
								return
							}
							codeDraft.Set("")
							update(state, func(v *appState) { v.oidcVerifier, v.oidcCode = verifier, "" })
							cx.OpenURL(startURL, func(opened bool) {
								if !opened {
									setError("无法打开系统浏览器以启动 OIDC 登录")
								}
							})
						}))
					}
					return vstack(core.Style{Gap: 6}, providers...)
				}),
				field(label("一次性兑换码", "One-time exchange code"), "oidc-code", codeDraft.Get, codeDraft.Set, label("粘贴回调页面显示的兑换码", "Paste the code shown by the callback page"), false),
				button(label("兑换并登录", "Exchange and sign in"), "oidc-exchange", ui.ButtonSecondary, func() {
					update(state, func(v *appState) { v.oidcCode = codeDraft.GetUntracked() })
					async(func(snapshot appState) (appState, error) {
						if snapshot.oidcVerifier == "" || snapshot.oidcCode == "" {
							return snapshot, errors.New("请先启动单点登录并粘贴有效兑换码")
						}
						api, err := client(snapshot)
						if err != nil {
							return snapshot, err
						}
						signedIn, err := api.ExchangeOIDC(context.Background(), snapshot.oidcCode, snapshot.oidcVerifier)
						if err != nil {
							return snapshot, err
						}
						api = api.WithToken(signedIn.AccessToken)
						user, err := api.Me(context.Background())
						if err != nil {
							return snapshot, err
						}
						models, modelErr := api.Models(context.Background())
						models = chatModels(models)
						devices, deviceErr := api.Devices(context.Background())
						snapshot.token, snapshot.user, snapshot.loggedIn, snapshot.page = signedIn.AccessToken, user, true, pageHome
						snapshot.oidcVerifier, snapshot.oidcCode = "", ""
						snapshot.models, snapshot.devices = models, devices
						if len(models) > 0 {
							snapshot.model = models[0].Name
						}
						if modelErr != nil {
							snapshot.err = modelErr.Error()
						}
						if deviceErr != nil {
							snapshot.err = deviceErr.Error()
						}
						return snapshot, nil
					})
				}),
				core.Dynamic(func(*core.Scope) core.Node {
					current := state.Get()
					if current.err == "" {
						return core.Group{}
					}
					return notice(current.err, true)
				}),
				core.Text{Content: label("账户令牌仅保存在当前进程内存中。", "Account tokens stay in process memory only."), Style: mutedStyle()},
			),
		),
	},
	}
}

func mainShell(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), client func(appState) (*APIClient, error), remoteCall func(appState, manager.Request) (manager.Result, error), refreshRemote func(appState) (appState, error), setError, setNotice func(string)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	navItems := []struct{ id, zh, en, glyph string }{
		{pageHome, "工作台", "Workbench", "⌂"}, {pageSessions, "远端会话", "Remote sessions", "◉"}, {pageDevices, "节点", "Devices", "◇"}, {pageModelHub, "模型中心", "Model hub", "▦"}, {"projects", "项目与审批", "Projects", "◇"}, {"tools", "协作与工具", "Tools", "▤"},
	}
	nav := make([]core.Node, 0, len(navItems)+3)
	for _, item := range navItems {
		item := item
		nav = append(nav, button(item.glyph+"   "+label(item.zh, item.en), "nav-"+item.id, ui.ButtonGhost, func() { update(state, func(v *appState) { v.page = item.id; v.err = "" }) }))
	}
	nav = append(nav,
		spacer(),
		core.Text{Content: label("连接模式", "Connection mode"), Style: mutedStyle()},
		core.Text{Content: label("云端模型 · 账户 API", "Cloud models · account API"), Style: core.Style{FontSize: 12}},
		core.Text{Content: label("远端会话 · 节点中继", "Remote sessions · node relay"), Style: core.Style{FontSize: 12}},
	)
	sidebar := vstack(core.Style{Width: core.Pt(230), Padding: core.All(18), Gap: 10, Background: appSurface, Borders: core.Edges{Right: 1}, BorderColors: core.EdgeColors{Right: appBorder}},
		hstack(core.Style{Gap: 10, Padding: core.Symmetric(8, 4)}, core.Text{Content: "S", Style: core.Style{Width: core.Pt(34), Height: core.Pt(34), Background: core.RGB(0x4169db), Color: core.RGB(0xffffff), FontWeight: core.FontWeightBold, TextAlign: core.TextAlignCenter, CornerRadius: 10}}, vstack(core.Style{Gap: 2}, core.Text{Content: "Sahayi", Style: core.Style{FontWeight: core.FontWeightBold, FontSize: 17}}, core.Text{Content: "Manager Client", Style: mutedStyle()})),
		vstack(core.Style{Gap: 5, Padding: core.Symmetric(14, 0)}, nav...),
		spacer(),
		core.Text{Content: s.user.Email, Style: mutedStyle()},
	)
	content := core.Dynamic(func(cx *core.Scope) core.Node {
		current := state.Get()
		var body core.Node
		switch current.page {
		case pageSessions:
			body = sessionsPage(cx, current, state, async, client, remoteCall, refreshRemote)
		case pageDevices:
			body = devicesPage(cx, current, state, async, client, refreshRemote)
		case pageModelHub:
			body = modelHubPage(current, state, async, remoteCall)
		case "projects":
			body = projectsPage(cx, current, client)
		case "tools":
			body = toolsPage(cx, current, client)
		case pageSettings:
			body = settingsPage(cx, current, state, client)
		default:
			body = workbenchPage(cx, current, state, async, client)
		}
		return vstack(core.Style{FlexGrow: 1, Gap: 0, Background: appBackground},
			headerBar(cx, current, state),
			core.Dynamic(func(*core.Scope) core.Node {
				latest := state.Get()
				if latest.err != "" {
					return notice(latest.err, true)
				}
				if latest.notice != "" {
					return notice(latest.notice, false)
				}
				return core.Group{}
			}),
			core.Scroll{Style: core.Style{FlexGrow: 1, Padding: core.All(20)}, Children: []core.Node{body}},
		)
	})
	if cx.Env().Window().Width < 760 {
		mobileNav := make([]core.Node, 0, len(navItems))
		for _, item := range navItems {
			item := item
			mobileNav = append(mobileNav, button(label(item.zh, item.en), "mobile-nav-"+item.id, ui.ButtonGhost, func() { update(state, func(v *appState) { v.page = item.id; v.err = "" }) }))
		}
		return vstack(core.Style{Width: core.Pct(100), Height: core.Pct(100), Background: appBackground},
			core.Scroll{Horizontal: true, Style: core.Style{Width: core.Pct(100), Height: core.Pt(44), Padding: core.Symmetric(6, 8), Background: appSurface, Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: appBorder}}, Children: mobileNav},
			content,
		)
	}
	return hstack(core.Style{Width: core.Pct(100), Height: core.Pct(100), Background: appBackground}, sidebar, content)
}

func workbenchPage(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), client func(appState) (*APIClient, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	stats := []core.Node{
		statCard(label("账户", "Account"), s.user.Username, s.user.Email),
		statCard(label("可用模型", "Available models"), fmt.Sprint(len(s.models)), label("服务端授权", "Server-provided")),
		statCard(label("远端节点", "Remote devices"), fmt.Sprint(len(s.devices)), label("需节点在线且已配对", "Requires online paired device")),
	}
	statRow := hstack(core.Style{Gap: 16, AlignItems: core.AlignStart}, stats...)
	if cx.Env().Window().Width < 760 {
		statRow = vstack(core.Style{Gap: 10}, stats...)
	}
	remotePanels := vstack(core.Style{Width: core.Pt(300), Gap: 14},
		panel(label("远端管理", "Remote management"),
			core.Text{Content: label("节点管理器连接", "Node manager connection"), Style: core.Style{FontWeight: core.FontWeightSemibold}},
			core.Text{Content: label("与云端模型对话分离；远端管理密钥由节点本地 Connector 保管。", "Separate from cloud chat; the node's local connector retains its manager secret."), Style: mutedStyle()},
			button(label("打开远端会话", "Open remote sessions"), "open-remote", ui.ButtonSecondary, func() { update(state, func(v *appState) { v.page = pageSessions }) }),
			button(label("模型中心", "Model hub"), "open-model-hub", ui.ButtonSecondary, func() { update(state, func(v *appState) { v.page = pageModelHub }) }),
		),
		panel(label("工作台状态", "Workbench status"), core.Text{Content: label("无演示数据。列表为空时表示服务器尚未返回记录。", "No demo data. Empty lists mean the server has no returned records."), Style: mutedStyle()}),
	)
	chat := cloudChatCard(cx, s, state, async, client)
	if cx.Env().Window().Width < 760 {
		return vstack(core.Style{FlexGrow: 1, Gap: 12}, statRow, chat, remotePanels)
	}
	return vstack(core.Style{FlexGrow: 1, Gap: 16}, statRow, hstack(core.Style{Gap: 16, AlignItems: core.AlignStart}, chat, remotePanels))
}

func cloudChatCard(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), client func(appState) (*APIClient, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	draft := core.NewSignal(cx, s.draft)
	modelNodes := make([]core.Node, 0, len(s.models)+1)
	if len(s.models) == 0 {
		modelNodes = append(modelNodes, core.Text{Content: label("模型列表为空或加载失败。", "No models returned or the model list failed to load."), Style: mutedStyle()})
	}
	for _, model := range s.models {
		model := model
		name := model.DisplayName
		if name == "" {
			name = model.Name
		}
		selected := model.Name == s.model
		if selected {
			name = "✓ " + name
		}
		modelNodes = append(modelNodes, button(name, "model-"+safeID(model.Name), ui.ButtonGhost, func() {
			update(state, func(v *appState) { v.model = model.Name; v.cost = nil; v.previewUnsupportedConfirmed = false })
		}))
	}
	messages := make([]core.Node, 0, len(s.cloudMessages)+1)
	if len(s.cloudMessages) == 0 {
		messages = append(messages, core.Text{Content: label("这里是云端模型对话（/v1/chat/completions）。尚无本地显示消息。", "Cloud model chat (/v1/chat/completions). No displayed messages yet."), Style: mutedStyle()})
	}
	for _, message := range s.cloudMessages {
		color := appText
		if message.Role == "assistant" {
			color = core.RGB(0x4964a4)
		}
		messages = append(messages, vstack(core.Style{Padding: core.All(10), Background: appSurface, CornerRadius: 10, Gap: 4}, core.Text{Content: strings.ToUpper(message.Role), Style: mutedStyle()}, core.Text{Content: message.Content, Style: core.Style{Color: color}}))
	}
	previewNodes := []core.Node{core.Text{Content: label("发送前先请求服务端成本预览；不展示估算值冒充账单。", "Request an API cost preview before sending; no estimates are presented as billing."), Style: mutedStyle()}}
	if s.cost != nil {
		previewNodes = []core.Node{
			core.Text{Content: fmt.Sprintf("%s · %s · %d → %d tokens", s.cost.Provider, s.cost.Model, s.cost.InputTokens, s.cost.OutputTokens), Style: core.Style{FontWeight: core.FontWeightSemibold}},
			core.Text{Content: fmt.Sprintf("$%.6f–$%.6f · %s", float64(s.cost.MinMicros)/1_000_000, float64(s.cost.MaxMicros)/1_000_000, s.cost.Decision), Style: core.Style{Color: core.RGB(0x4964a4)}},
		}
		if s.cost.RemainingMicros == nil {
			previewNodes = append(previewNodes, core.Text{Content: label("剩余额度：不限额", "Remaining budget: unlimited"), Style: mutedStyle()})
		} else {
			previewNodes = append(previewNodes, core.Text{Content: fmt.Sprintf("%s: $%.6f", label("剩余额度", "Remaining budget"), float64(*s.cost.RemainingMicros)/1_000_000), Style: mutedStyle()})
		}
		for _, limit := range s.cost.Limits {
			remaining := label("不限额", "unlimited")
			if limit.RemainingMicros != nil {
				remaining = fmt.Sprintf("$%.6f", float64(*limit.RemainingMicros)/1_000_000)
			}
			previewNodes = append(previewNodes, core.Text{Content: fmt.Sprintf("%s · %s", limit.Scope, remaining), Style: mutedStyle()})
		}
		if s.cost.Reason != nil && *s.cost.Reason != "" {
			previewNodes = append(previewNodes, core.Text{Content: *s.cost.Reason, Style: core.Style{Color: core.RGB(0xb4444c)}})
		}
	}
	return panel(localized(s, "云端模型对话", "Cloud model chat"),
		hstack(core.Style{Gap: 8, AlignItems: core.AlignCenter}, core.Text{Content: label("模型", "Model"), Style: mutedStyle()}, core.Dynamic(func(*core.Scope) core.Node { return vstack(core.Style{Gap: 3}, modelNodes...) }), spacer(), core.Text{Content: "CLOUD API", Style: core.Style{FontSize: 11, FontWeight: core.FontWeightBold, Color: core.RGB(0x4964a4)}}),
		core.Scroll{Style: core.Style{Height: core.Pt(215), Padding: core.All(8)}, Children: messages},
		field(label("消息", "Message"), "cloud-draft", draft.Get, draft.Set, label("输入要发送给云端模型的消息…", "Message for the cloud model…"), false),
		hstack(core.Style{Gap: 8},
			button(label("成本预览", "Preview cost"), "cost-preview", ui.ButtonSecondary, func() {
				typed := draft.GetUntracked()
				update(state, func(v *appState) { v.draft, v.cost = typed, nil })
				async(func(snapshot appState) (appState, error) {
					if strings.TrimSpace(snapshot.draft) == "" {
						return snapshot, errors.New("请先输入消息")
					}
					api, err := client(snapshot)
					if err != nil {
						return snapshot, err
					}
					preview, err := api.Cost(context.Background(), snapshot.model, snapshot.draft, 512)
					if err != nil {
						if costPreviewUnsupported(err) {
							snapshot.previewUnsupportedConfirmed = false
							snapshot.confirmChatWithoutPreview = true
							return snapshot, nil
						}
						return snapshot, err
					}
					snapshot.cost = &preview
					if preview.Decision == "reject" {
						snapshot.notice = localized(snapshot, "服务端预算策略拒绝了本次请求。", "The server budget policy rejected this request.")
					}
					return snapshot, nil
				})
			}),
			button(label("发送", "Send"), "cloud-send", ui.ButtonPrimary, func() {
				typed := draft.GetUntracked()
				update(state, func(v *appState) { v.draft = typed })
				async(func(snapshot appState) (appState, error) {
					if strings.TrimSpace(snapshot.draft) == "" {
						return snapshot, errors.New("请先输入消息")
					}
					if snapshot.cost == nil && !snapshot.previewUnsupportedConfirmed {
						return snapshot, errors.New("发送前必须成功取得成本预览或明确确认服务器未实现该接口")
					}
					if snapshot.cost != nil && snapshot.cost.Decision != "allow" {
						return snapshot, errors.New("成本预览未允许本次请求")
					}
					api, err := client(snapshot)
					if err != nil {
						return snapshot, err
					}
					userMessage := ChatMessage{Role: "user", Content: snapshot.draft}
					history := append(append([]ChatMessage(nil), snapshot.cloudMessages...), userMessage)
					answer, err := api.Chat(context.Background(), snapshot.model, history, 512)
					if err != nil {
						if strings.Contains(strings.ToLower(err.Error()), "budget") || strings.Contains(err.Error(), "额度") || strings.Contains(err.Error(), "预算") {
							return snapshot, fmt.Errorf("Go 服务端预算/计费校验拒绝本次请求：%w", err)
						}
						return snapshot, err
					}
					snapshot.cloudMessages = append(history, ChatMessage{Role: "assistant", Content: answer})
					snapshot.draft, snapshot.cost, snapshot.previewUnsupportedConfirmed = "", nil, false
					return snapshot, nil
				})
			}),
		),
		panel(label("成本预览", "Cost preview"), previewNodes...),
		ui.AlertDialog{TestID: "confirm-chat-without-preview", Open: func() bool { return state.Get().confirmChatWithoutPreview }, OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				update(state, func(v *appState) { v.confirmChatWithoutPreview = false })
			}
		}, Title: label("无法提供预算预览", "Budget preview unavailable"), Description: label("服务器未部署成本预览。继续后仍会执行 Go 自身的预算/计费校验；此确认不能覆盖服务器拒绝。", "The server has no cost preview endpoint. Continuing still runs Go's own budget and billing checks; this confirmation cannot override a server rejection."), Actions: []ui.AlertAction{
			{Text: label("取消", "Cancel"), Variant: ui.ButtonSecondary, Role: core.AlertCancel, TestID: "cancel-chat-without-preview"},
			{Text: label("继续", "Continue"), Variant: ui.ButtonPrimary, Default: true, TestID: "accept-chat-without-preview", OnPress: func() {
				update(state, func(v *appState) { v.confirmChatWithoutPreview = false; v.previewUnsupportedConfirmed = true })
			}},
		}},
	)
}

func sessionsPage(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), client func(appState) (*APIClient, error), remoteCall func(appState, manager.Request) (manager.Result, error), refreshRemote func(appState) (appState, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	managerNodes := []core.Node{core.Text{Content: label("未连接管理客户端。请先在节点页选择在线节点并输入手工配对密钥。", "No manager connected. Select an online device; its local connector handles its secret."), Style: mutedStyle()}}
	if len(s.managers) > 0 {
		managerNodes = nil
		for _, item := range s.managers {
			item := item
			managerNodes = append(managerNodes, button(item.Name+" · "+item.Provider+" · "+item.Status, "manager-"+safeID(item.ID), ui.ButtonGhost, func() {
				async(func(snapshot appState) (appState, error) {
					snapshot.managerID, snapshot.sessionID = item.ID, ""
					snapshot.sessions, snapshot.messages, snapshot.approvals, snapshot.managerModels = nil, nil, nil, nil
					if managerHasCapability(snapshot.managers, item.ID, "model.list") {
						result, err := remoteCall(snapshot, manager.Request{Action: "model.list", ManagerID: item.ID})
						if err != nil {
							return snapshot, err
						}
						snapshot.managerModels = result.Models
					}
					if managerHasCapability(snapshot.managers, item.ID, "session.list") {
						result, err := remoteCall(snapshot, manager.Request{Action: "session.list", ManagerID: item.ID})
						if err != nil {
							return snapshot, err
						}
						snapshot.sessions = result.Sessions
					}
					return snapshot, nil
				})
			}))
		}
	}
	sessionNodes := []core.Node{core.Text{Content: label("服务器未返回会话。", "No sessions were returned by the manager."), Style: mutedStyle()}}
	if len(s.sessions) > 0 {
		sessionNodes = nil
		for _, item := range s.sessions {
			item := item
			name := item.Title
			if name == "" {
				name = item.ID
			}
			sessionNodes = append(sessionNodes, button(item.State+" · "+name, "session-"+safeID(item.ID), ui.ButtonGhost, func() {
				async(func(snapshot appState) (appState, error) {
					if !managerHasCapability(snapshot.managers, snapshot.managerID, "session.read") {
						return snapshot, errors.New("当前管理器未声明 session.read 能力")
					}
					result, err := remoteCall(snapshot, manager.Request{Action: "session.read", ManagerID: snapshot.managerID, SessionID: item.ID})
					if err != nil {
						return snapshot, err
					}
					snapshot.sessionID, snapshot.messages, snapshot.approvals = item.ID, result.Messages, result.Approvals
					return snapshot, nil
				})
			}))
		}
	}
	if !managerHasCapability(s.managers, s.managerID, "session.list") {
		sessionNodes = []core.Node{core.Text{Content: label("当前管理器未声明 session.list 能力。", "The selected manager does not declare session.list capability."), Style: mutedStyle()}}
	}
	messageNodes := []core.Node{core.Text{Content: label("选择会话以读取真实历史消息。", "Select a session to read its actual history."), Style: mutedStyle()}}
	if s.sessionID != "" {
		messageNodes = nil
		if len(s.messages) == 0 {
			messageNodes = append(messageNodes, core.Text{Content: label("管理器未返回消息；会话可能为空或不支持读取。", "The manager returned no messages; this session may be empty or reading may be unsupported."), Style: mutedStyle()})
		}
		for _, item := range s.messages {
			item := item
			messageNodes = append(messageNodes, messageCard(item.Role, item.Text))
		}
	}
	approvalNodes := []core.Node{core.Text{Content: label("没有待处理审批。", "No pending approvals."), Style: mutedStyle()}}
	if len(s.approvals) > 0 {
		approvalNodes = nil
		for _, item := range s.approvals {
			item := item
			approvalNodes = append(approvalNodes, panel(label("待审批 · 请回原管理器确认", "Pending approval · confirm in the original manager"), core.Text{Content: item.Text}, core.Text{Content: label("当前统一协议不提供安全的审批 ID 关联，Sahayi 不代替 Kettu/Ovis/Orca 批准。", "The shared protocol cannot safely correlate approval IDs; Sahayi does not approve on behalf of Kettu/Ovis/Orca."), Style: mutedStyle()}))
		}
	}
	listPanel := vstack(core.Style{Width: core.Pt(300), Gap: 14},
		panel(label("管理客户端", "Manager clients"), vstack(core.Style{Gap: 6}, managerNodes...), button(label("刷新管理器、会话和模型", "Refresh managers, sessions and models"), "refresh-remote", ui.ButtonSecondary, func() { async(refreshRemote) })),
		panel(label("会话列表", "Sessions"), vstack(core.Style{Gap: 5}, sessionNodes...)),
	)
	var detailPanel core.Node
	switch {
	case managerHasCapability(s.managers, s.managerID, "file.list"):
		detailPanel = workspacePanel(cx, s, state, async, remoteCall)
	case managerHasCapability(s.managers, s.managerID, "model.list"):
		detailPanel = modelHubPage(s, state, async, remoteCall)
	default:
		detailPanel = vstack(core.Style{FlexGrow: 1, Gap: 14},
			panel(label("远端会话历史", "Remote session history"), core.Text{Content: label("远端数据 · 通过节点管理器读取，不是云端聊天；应用层加密状态取决于已部署的节点 Connector", "Remote data · read through the device manager, not cloud chat; application-layer encryption depends on the deployed node connector"), Style: mutedStyle()}, core.Scroll{Style: core.Style{FlexGrow: 1, Height: core.Pt(300), Gap: 8}, Children: messageNodes}, remoteComposer(cx, s, state, async, remoteCall)),
			panel(label("审批", "Approvals"), vstack(core.Style{Gap: 8}, approvalNodes...)),
		)
	}
	if cx.Env().Window().Width < 760 {
		return vstack(core.Style{FlexGrow: 1, Gap: 14}, listPanel, detailPanel)
	}
	return hstack(core.Style{FlexGrow: 1, Gap: 14, AlignItems: core.AlignStart}, listPanel, detailPanel)
}

func remoteComposer(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), remoteCall func(appState, manager.Request) (manager.Result, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	draft := core.NewSignal(cx, s.draft)
	mode := core.NewSignal(cx, s.mode)
	canStart := managerHasCapability(s.managers, s.managerID, "session.start")
	canSend := managerHasCapability(s.managers, s.managerID, "session.send")
	canStop := managerHasCapability(s.managers, s.managerID, "session.stop")
	kettu := strings.EqualFold(managerProvider(s.managers, s.managerID), "kettu")
	if s.sessionID == "" {
		if !canStart {
			return core.Text{Content: label("当前管理器未声明 session.start 能力。", "The selected manager does not declare session.start capability."), Style: mutedStyle()}
		}
		picker := modePicker(s, mode)
		if kettu {
			picker = modePickerOnlyAsk(s, mode)
		}
		return vstack(core.Style{Gap: 8}, field(label("新会话目标", "New session prompt"), "new-session-text", draft.Get, draft.Set, label("输入新任务目标…", "Enter a task…"), false),
			picker,
			core.Text{Content: label("Bypass Permissions 与 Full Access 已禁用。", "Bypass Permissions and Full Access are disabled."), Style: core.Style{Color: core.RGB(0xb4444c)}},
			button(label("开始远端会话", "Start remote session"), "remote-start", ui.ButtonPrimary, func() {
				typed, selectedMode := draft.GetUntracked(), normalizeMode(mode.GetUntracked())
				update(state, func(v *appState) { v.draft, v.mode = typed, selectedMode })
				async(func(snapshot appState) (appState, error) {
					if strings.TrimSpace(snapshot.draft) == "" {
						return snapshot, errors.New("请输入会话目标")
					}
					result, err := remoteCall(snapshot, manager.Request{Action: "session.start", ManagerID: snapshot.managerID, Text: snapshot.draft, Mode: normalizeMode(snapshot.mode)})
					if err != nil {
						return snapshot, err
					}
					if result.SessionID == "" {
						return snapshot, errors.New("管理器没有返回 session_id；未显示为启动成功")
					}
					snapshot.sessionID, snapshot.draft = result.SessionID, ""
					read, err := remoteCall(snapshot, manager.Request{Action: "session.read", ManagerID: snapshot.managerID, SessionID: result.SessionID})
					if err != nil {
						return snapshot, err
					}
					snapshot.messages, snapshot.approvals = read.Messages, read.Approvals
					return snapshot, nil
				})
			}),
		)
	}
	if !canSend && !canStop {
		return core.Text{Content: label("当前会话为只读；管理器没有声明发送或停止能力。", "This session is read-only; the manager declares no send or stop capability."), Style: mutedStyle()}
	}
	return vstack(core.Style{Gap: 8}, field(label("回复", "Reply"), "remote-reply", draft.Get, draft.Set, label("输入要发送给远端管理器的回复…", "Reply to the remote manager…"), false),
		hstack(core.Style{Gap: 8},
			button(label("发送回复", "Send reply"), "remote-send", ui.ButtonPrimary, func() {
				if !canSend {
					return
				}
				typed, selectedMode := draft.GetUntracked(), normalizeMode(mode.GetUntracked())
				update(state, func(v *appState) { v.draft, v.mode = typed, selectedMode })
				async(func(snapshot appState) (appState, error) {
					if strings.TrimSpace(snapshot.draft) == "" {
						return snapshot, errors.New("请输入回复内容")
					}
					_, err := remoteCall(snapshot, manager.Request{Action: "session.send", ManagerID: snapshot.managerID, SessionID: snapshot.sessionID, Text: snapshot.draft, Mode: normalizeMode(snapshot.mode)})
					if err != nil {
						return snapshot, err
					}
					read, err := remoteCall(snapshot, manager.Request{Action: "session.read", ManagerID: snapshot.managerID, SessionID: snapshot.sessionID})
					if err != nil {
						return snapshot, err
					}
					snapshot.draft, snapshot.messages, snapshot.approvals = "", read.Messages, read.Approvals
					return snapshot, nil
				})
			}),
			button(label("停止", "Stop"), "remote-stop", ui.ButtonDanger, func() {
				if !canStop {
					return
				}
				async(func(snapshot appState) (appState, error) {
					_, err := remoteCall(snapshot, manager.Request{Action: "session.stop", ManagerID: snapshot.managerID, SessionID: snapshot.sessionID})
					if err != nil {
						return snapshot, err
					}
					read, err := remoteCall(snapshot, manager.Request{Action: "session.read", ManagerID: snapshot.managerID, SessionID: snapshot.sessionID})
					if err != nil {
						return snapshot, err
					}
					snapshot.messages, snapshot.approvals = read.Messages, read.Approvals
					return snapshot, nil
				})
			}),
		),
		func() core.Node {
			if kettu {
				return modePickerOnlyAsk(s, mode)
			}
			return modePicker(s, mode)
		}(),
		core.Text{Content: label("高风险绕过选项保持禁用；权限变更交由远端管理器实际执行。", "High-risk bypass modes stay disabled; the remote manager applies permission changes."), Style: mutedStyle()},
	)
}

func devicesPage(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), client func(appState) (*APIClient, error), refreshRemote func(appState) (appState, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	deviceID := core.NewSignal(cx, s.deviceID)
	deviceNodes := []core.Node{core.Text{Content: label("服务器未返回配对设备。", "The server returned no paired devices."), Style: mutedStyle()}}
	if len(s.devices) > 0 {
		deviceNodes = nil
		for _, device := range s.devices {
			device := device
			deviceNodes = append(deviceNodes, button(device.Name+" · "+device.Platform+" · "+device.Presence, "device-"+safeID(device.ID), ui.ButtonGhost, func() {
				update(state, func(v *appState) {
					v.deviceID, v.managerID, v.sessionID = device.ID, "", ""
					v.managers, v.sessions, v.messages, v.approvals, v.managerModels = nil, nil, nil, nil, nil
				})
			}))
		}
	}
	devicePanel := vstack(core.Style{FlexGrow: 1, Gap: 14},
		panel(label("节点", "Devices"), core.Text{Content: label("来自 GET /api/remote/v1/devices 的真实设备记录", "Live device records from GET /api/remote/v1/devices")}, vstack(core.Style{Gap: 6}, deviceNodes...),
			button(label("刷新节点", "Refresh devices"), "refresh-devices", ui.ButtonSecondary, func() {
				async(func(snapshot appState) (appState, error) {
					api, err := client(snapshot)
					if err != nil {
						return snapshot, err
					}
					devices, err := api.Devices(context.Background())
					if err != nil {
						return snapshot, err
					}
					snapshot.devices = devices
					return snapshot, nil
				})
			}),
		),
		panel(label("配对新节点", "Pair a new device"), core.Text{Content: label("配对码只在本机生成；目标节点必须主动兑换。", "The pairing code is generated by the server; the target device must redeem it.")}, button(label("生成一次性配对码", "Create one-time pairing code"), "create-pairing", ui.ButtonPrimary, func() {
			async(func(snapshot appState) (appState, error) {
				api, err := client(snapshot)
				if err != nil {
					return snapshot, err
				}
				pairing, err := api.CreatePairing(context.Background())
				if err != nil {
					return snapshot, err
				}
				snapshot.notice = fmt.Sprintf("配对码：%s · 到期：%s", pairing.Code, pairing.ExpiresAt)
				return snapshot, nil
			})
		})),
	)
	pairingKey := core.NewSignal(cx, s.pairingKeys[s.deviceID])
	trustServer := core.NewSignal(cx, s.trustedServers[s.deviceID])
	connectionPanel := panel(label("节点管理器连接", "Device manager connection"),
		core.Text{Content: label("这是节点到管理器的端到端配对密钥，独立于 Kettu 密钥；仅保存在当前进程内存。留空时只有明确选择信任服务器才允许连接，服务器可读取管理数据。", "This node-to-manager end-to-end pairing key is separate from any Kettu key and stays in process memory. Without it, explicitly trusting the server allows connection but lets the server read manager data."), Style: mutedStyle()},
		field(label("当前节点 ID", "Selected device ID"), "device-id", deviceID.Get, func(value string) {
			deviceID.Set(value)
			id := strings.TrimSpace(value)
			pairingKey.Set(s.pairingKeys[id])
			trustServer.Set(s.trustedServers[id])
		}, label("先从左侧选择节点", "Select a device from the list"), false),
		field(label("节点配对密钥（可选）", "Node pairing key (optional)"), "node-pairing-key", pairingKey.Get, pairingKey.Set, label("此节点独立的端到端密钥", "Per-node end-to-end key"), true),
		ui.Checkbox{TestID: "trust-server", Text: label("我明确选择信任服务器（隐私降低）", "I explicitly trust the server (reduced privacy)"), Checked: trustServer.Get, OnChange: trustServer.Set},
		button(label("发现管理客户端", "Discover managers"), "discover-managers", ui.ButtonPrimary, func() {
			id, key, trusted := strings.TrimSpace(deviceID.GetUntracked()), pairingKey.GetUntracked(), trustServer.GetUntracked()
			update(state, func(v *appState) {
				if v.deviceID != id || v.pairingKeys[id] != key || v.trustedServers[id] != trusted {
					v.managerID, v.sessionID = "", ""
					v.managers, v.sessions, v.messages, v.approvals, v.managerModels = nil, nil, nil, nil, nil
					v.confirmModelSwitch = false
				}
				v.deviceID = id
				if v.pairingKeys == nil {
					v.pairingKeys = map[string]string{}
				}
				if v.trustedServers == nil {
					v.trustedServers = map[string]bool{}
				}
				v.pairingKeys[id], v.trustedServers[id] = key, trusted
			})
			async(refreshRemote)
		}),
		core.Text{Content: label("连接不可用、权限不足和不支持的能力会显示真实错误。", "Unavailable connections, denied access and unsupported actions remain visible as errors."), Style: core.Style{Color: core.RGB(0x9c5b11)}},
	)
	if cx.Env().Window().Width < 760 {
		return vstack(core.Style{FlexGrow: 1, Gap: 14}, devicePanel, connectionPanel)
	}
	return hstack(core.Style{FlexGrow: 1, Gap: 16, AlignItems: core.AlignStart}, devicePanel, connectionPanel)
}

func settingsPage(cx *core.Scope, s appState, state *core.Signal[appState], client func(appState) (*APIClient, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	return vstack(core.Style{FlexGrow: 1, Gap: 14},
		panel(label("外观与语言", "Appearance and language"),
			hstack(core.Style{Gap: 8}, button(label("浅色 / 深色", "Light / dark"), "appearance-setting", ui.ButtonSecondary, func() { toggleAppearance(cx, state) }), button(label("切换主题", "Switch theme"), "theme-setting", ui.ButtonSecondary, func() { toggleTheme(cx, state) }), button(label("切换语言", "Switch language"), "language-setting", ui.ButtonSecondary, func() {
				toggleLanguage(cx, state)
			})),
			core.Text{Content: fmt.Sprintf("%s · %s · %s", s.appearance, s.theme, s.language), Style: mutedStyle()},
		),
		panel(label("服务端连接", "Server connection"), core.Text{Content: s.server}, core.Text{Content: label("账号令牌仅保存在进程内存；节点配对密钥按节点隔离，同样仅保存在当前进程内存。", "The account token and per-node pairing keys stay in process memory; sign in again after restarting."), Style: mutedStyle()}),
		panel(label("数据边界", "Data boundaries"), core.Text{Content: label("云端聊天通过 /v1/chat/completions；远端管理通过 manager.Call 连接节点。两种会话不会混合。", "Cloud chat uses /v1/chat/completions; remote management uses manager.Call to reach the device. They remain separate."), Style: mutedStyle()}),
	)
}

func modelHubPage(s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), remoteCall func(appState, manager.Request) (manager.Result, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	if s.deviceID == "" || s.managerID == "" {
		return panel(label("本机与远端模型中心", "Local and remote model hub"), core.Text{Content: label("请先在节点页选择节点并发现管理客户端。", "Select a device and discover managers on the Devices page first."), Style: mutedStyle()})
	}
	capable := managerHasCapability(s.managers, s.managerID, "model.list")
	nodes := []core.Node{}
	if !capable {
		nodes = append(nodes, core.Text{Content: label("当前管理器未声明 model.list 能力。", "The selected manager does not declare model.list capability."), Style: mutedStyle()})
	}
	if capable && len(s.managerModels) == 0 {
		nodes = append(nodes, core.Text{Content: label("当前管理器没有返回模型配置。", "The manager returned no model configurations."), Style: mutedStyle()})
	}
	for _, option := range s.managerModels {
		option := option
		status := label("可用", "Available")
		if option.Active {
			status = label("当前", "Active")
		}
		nodes = append(nodes, vstack(core.Style{Padding: core.All(12), Gap: 7, Background: appBackground, CornerRadius: 10},
			core.Text{Content: option.Name + " · " + option.Kind + " · " + status, Style: core.Style{FontWeight: core.FontWeightSemibold}},
			core.Text{Content: option.ID, Style: mutedStyle()},
		))
		if option.Kind == "profile" && managerHasCapability(s.managers, s.managerID, "model.switch") {
			nodes = append(nodes, button(label("切换配置", "Switch profile")+" · "+option.Name, "model-switch-"+safeID(option.ID), ui.ButtonSecondary, func() {
				update(state, func(v *appState) {
					v.pendingProfileID, v.pendingProfileName, v.confirmModelSwitch = option.ID, option.Name, true
				})
			}))
		}
	}
	return vstack(core.Style{FlexGrow: 1, Gap: 14},
		panel(label("本机与远端模型中心", "Local and remote model hub"),
			core.Text{Content: label("模型来自所选节点上的真实 manager model.list 返回；Magpie 项为只读呈现。", "Models are the actual model.list response from the selected node; Magpie entries are displayed read-only."), Style: mutedStyle()},
			button(label("刷新模型", "Refresh models"), "refresh-manager-models", ui.ButtonSecondary, func() {
				async(func(snapshot appState) (appState, error) {
					if !managerHasCapability(snapshot.managers, snapshot.managerID, "model.list") {
						return snapshot, errors.New("当前管理器未声明 model.list 能力")
					}
					result, err := remoteCall(snapshot, manager.Request{Action: "model.list", ManagerID: snapshot.managerID})
					if err != nil {
						return snapshot, err
					}
					snapshot.managerModels = result.Models
					return snapshot, nil
				})
			}),
			vstack(core.Style{Gap: 8}, nodes...),
		),
		ui.AlertDialog{TestID: "confirm-model-switch", Open: func() bool { return state.Get().confirmModelSwitch }, OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				update(state, func(v *appState) { v.confirmModelSwitch = false })
			}
		}, Title: label("确认切换模型配置？", "Confirm model profile switch?"), DescriptionFunc: func() string {
			return fmt.Sprintf("%s · %s", label("仅切换 profile 类型，不会改写 Magpie 配置", "Only profile entries can be switched; Magpie config is not modified"), state.Get().pendingProfileName)
		}, Actions: []ui.AlertAction{
			{Text: label("取消", "Cancel"), Variant: ui.ButtonSecondary, Role: core.AlertCancel, TestID: "cancel-model-switch"},
			{Text: label("确认切换", "Confirm switch"), Variant: ui.ButtonPrimary, Default: true, TestID: "accept-model-switch", OnPress: func() {
				current := state.GetUntracked()
				update(state, func(v *appState) { v.confirmModelSwitch = false })
				async(func(snapshot appState) (appState, error) {
					if !managerHasCapability(snapshot.managers, snapshot.managerID, "model.switch") {
						return snapshot, errors.New("当前管理器未声明 model.switch 能力")
					}
					_, err := remoteCall(snapshot, manager.Request{Action: "model.switch", ManagerID: snapshot.managerID, ProfileID: current.pendingProfileID, Mode: normalizeMode(snapshot.mode)})
					if err != nil {
						return snapshot, err
					}
					listed, err := remoteCall(snapshot, manager.Request{Action: "model.list", ManagerID: snapshot.managerID})
					if err != nil {
						return snapshot, err
					}
					snapshot.managerModels = listed.Models
					snapshot.notice = label("管理器已确认切换模型配置。", "Manager confirmed the model profile switch.")
					return snapshot, nil
				})
			}},
		}},
	)
}

func managerProvider(managers []manager.Manifest, managerID string) string {
	for _, item := range managers {
		if item.ID == managerID {
			return item.Provider
		}
	}
	return ""
}

func managerHasCapability(managers []manager.Manifest, managerID, capability string) bool {
	for _, item := range managers {
		if item.ID == managerID {
			for _, advertised := range item.Capabilities {
				if advertised == capability {
					return true
				}
			}
			return false
		}
	}
	return false
}

func chatModels(models []Model) []Model {
	filtered := make([]Model, 0, len(models))
	for _, model := range models {
		if model.Capabilities.Chat && strings.TrimSpace(model.Name) != "" {
			filtered = append(filtered, model)
		}
	}
	return filtered
}

func modePickerOnlyAsk(s appState, selected *core.Signal[string]) core.Node {
	selected.Set(modeAlwaysAsk)
	return vstack(core.Style{Gap: 5},
		core.Text{Content: localized(s, "Kettu 仅支持每次询问模式。", "Kettu supports Always ask mode only."), Style: mutedStyle()},
		ui.ToggleButton{Text: localized(s, "每次询问", "Always ask"), TestID: "permission-mode-always_ask", On: func() bool { return selected.Get() == modeAlwaysAsk }, OnChange: func(on bool) {
			if on {
				selected.Set(modeAlwaysAsk)
			}
		}},
	)
}

func modePicker(s appState, selected *core.Signal[string]) core.Node {
	labels := []struct{ value, text string }{
		{modeAlwaysAsk, localized(s, "每次询问", "Always ask")},
		{modeAcceptEdits, localized(s, "接受编辑", "Accept edits")},
		{modePlan, localized(s, "规划", "Plan")},
		{modeAuto, localized(s, "自动", "Auto")},
		{modeDontAsk, localized(s, "不再询问", "Don't ask")},
	}
	buttons := make([]core.Node, 0, len(labels))
	for _, option := range labels {
		option := option
		buttons = append(buttons, ui.ToggleButton{
			Text:   option.text,
			TestID: "permission-mode-" + option.value,
			On:     func() bool { return selected.Get() == option.value },
			OnChange: func(on bool) {
				if on {
					selected.Set(option.value)
				}
			},
		})
	}
	return vstack(core.Style{Gap: 5},
		core.Text{Content: localized(s, "权限模式", "Permission mode"), Style: core.Style{FontSize: 13, FontWeight: core.FontWeightSemibold}},
		ui.ToggleGroup{Label: localized(s, "权限模式", "Permission mode"), TestID: "permission-modes", Style: core.Style{Width: core.Pct(100), Wrap: core.Wrap, Gap: 5}, Children: buttons},
		core.Text{Content: localized(s, "Bypass Permissions 与 Full Access 已禁用。", "Bypass Permissions and Full Access are disabled."), Style: core.Style{Color: core.RGB(0xb4444c), FontSize: 12}},
	)
}

func normalizeMode(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case modeAcceptEdits:
		return modeAcceptEdits
	case modePlan:
		return modePlan
	case modeAuto:
		return modeAuto
	case modeDontAsk:
		return modeDontAsk
	default:
		return modeAlwaysAsk
	}
}

func update(state *core.Signal[appState], change func(*appState)) {
	current := state.GetUntracked()
	change(&current)
	state.Set(current)
}

func localized(s appState, zh, en string) string {
	if s.language == "en" {
		return en
	}
	return zh
}

func pageTitle(s appState) string {
	switch s.page {
	case pageSessions:
		return localized(s, "远端会话", "Remote sessions")
	case pageDevices:
		return localized(s, "节点与配对", "Devices and pairing")
	case pageModelHub:
		return localized(s, "本机与远端模型中心", "Local and remote model hub")
	case "projects":
		return localized(s, "项目与审批", "Projects")
	case "tools":
		return localized(s, "协作与工具", "Tools")
	case pageSettings:
		return localized(s, "统一设置", "Settings")
	default:
		return localized(s, "工作台", "Workbench")
	}
}

func safeID(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 24 {
		value = value[:24]
	}
	var result strings.Builder
	for _, r := range value {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			result.WriteRune(r)
		}
	}
	if result.Len() == 0 {
		return "item"
	}
	return result.String()
}

var (
	appBackground = core.RGB(0xf5f7fb)
	appSurface    = core.RGB(0xffffff)
	appBorder     = core.RGB(0xdfe5ef)
	appText       = core.RGB(0x20293b)
	appMuted      = core.RGB(0x6b7487)
)

func setAppColors(dark bool) {
	if dark {
		appBackground = core.RGB(0x151a24)
		appSurface = core.RGB(0x202736)
		appBorder = core.RGB(0x344055)
		appText = core.RGB(0xf2f5fa)
		appMuted = core.RGB(0xa4afc2)
		return
	}
	appBackground = core.RGB(0xf5f7fb)
	appSurface = core.RGB(0xffffff)
	appBorder = core.RGB(0xdfe5ef)
	appText = core.RGB(0x20293b)
	appMuted = core.RGB(0x6b7487)
}

func vstack(style core.Style, children ...core.Node) core.View {
	if style.Direction == 0 {
		style.Direction = core.Column
	}
	return core.View{Style: style, Children: children}
}

func hstack(style core.Style, children ...core.Node) core.View {
	style.Direction = core.Row
	return core.View{Style: style, Children: children}
}

func spacer() core.Node { return core.View{Style: core.Style{FlexGrow: 1}} }

func cardStyle() core.Style {
	return core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420), Padding: core.All(24), Gap: 16, Background: appSurface, BorderWidth: 1, BorderColor: appBorder, CornerRadius: 16}
}

func panel(title string, children ...core.Node) core.Node {
	nodes := []core.Node{core.Text{Content: title, Style: core.Style{FontSize: 16, FontWeight: core.FontWeightSemibold}}}
	nodes = append(nodes, children...)
	return vstack(core.Style{FlexGrow: 1, Padding: core.All(16), Gap: 12, Background: appSurface, BorderWidth: 1, BorderColor: appBorder, CornerRadius: 14}, nodes...)
}

func statCard(title, value, detail string) core.Node {
	return vstack(core.Style{FlexGrow: 1, Padding: core.All(16), Gap: 7, Background: appSurface, BorderWidth: 1, BorderColor: appBorder, CornerRadius: 14}, core.Text{Content: title, Style: mutedStyle()}, core.Text{Content: value, Style: core.Style{FontSize: 21, FontWeight: core.FontWeightBold}}, core.Text{Content: detail, Style: mutedStyle()})
}

func mutedStyle() core.Style { return core.Style{Color: appMuted, FontSize: 13} }

func field(label, id string, value func() string, onChange func(string), placeholder string, masked bool) core.Node {
	return vstack(core.Style{Gap: 5}, core.Text{Content: label, Style: core.Style{FontSize: 13, FontWeight: core.FontWeightSemibold}}, ui.Input{TestID: id, Label: label, Value: value, OnChange: onChange, Placeholder: placeholder, Masked: masked, Style: core.Style{Width: core.Pct(100), Padding: core.Symmetric(10, 12), Background: appSurface, BorderWidth: 1, BorderColor: appBorder, CornerRadius: 8}})
}

func button(text, id string, variant ui.ButtonVariant, onPress func()) core.Node {
	return ui.Button{Text: text, TestID: id, Variant: variant, OnPress: onPress, Size: ui.SizeDefault}
}

func notice(text string, isError bool) core.Node {
	colorHex := uint32(0x18794e)
	if isError {
		colorHex = 0xb4444c
	}
	return core.View{Style: core.Style{Padding: core.Symmetric(9, 16), Background: core.RGBA(colorHex, 0.12)}, Children: []core.Node{core.Text{Content: text, Style: core.Style{Color: core.RGB(colorHex), FontSize: 13}}}}
}

func messageCard(role, text string) core.Node {
	return vstack(core.Style{Padding: core.All(11), Gap: 4, Background: appSurface, BorderWidth: 1, BorderColor: appBorder, CornerRadius: 10}, core.Text{Content: strings.ToUpper(role), Style: mutedStyle()}, core.Text{Content: text})
}
