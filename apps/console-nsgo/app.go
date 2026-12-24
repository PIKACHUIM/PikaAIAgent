// Command console-nsgo is Sahayi's cross-platform native NSGo client.
package main

import (
	"context"
	"errors"
	"fmt"
	"github.com/nsgo-dev/nsgo"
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
	state := core.NewSignalFunc(cx, appState{
		server: defaultServerURL, page: pageHome, language: "zh-CN",
		appearance: "system", theme: "ocean", mode: modeAlwaysAsk,
	}, func(a, b appState) bool { return reflect.DeepEqual(a, b) })
	cx.SetTheme(core.DefaultTheme())
	cx.SetAppearance(core.AppearanceLight)
	setAppColors(false)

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
				if err != nil {
					latest := state.GetUntracked()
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
		api, err := client(s)
		if err != nil {
			return manager.Result{}, err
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
		listed, err := remoteCall(s, manager.Request{Action: "session.list", ManagerID: s.managerID})
		if err != nil {
			return s, err
		}
		s.sessions = listed.Sessions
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
		{pageHome, "工作台", "Workbench", "⌂"}, {pageSessions, "远端会话", "Remote sessions", "◉"}, {pageDevices, "节点", "Devices", "◇"}, {pageSettings, "设置", "Settings", "⚙"},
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
		case pageSettings:
			body = settingsPage(cx, current, state, client)
		default:
			body = workbenchPage(cx, current, state, async, client)
		}
		return vstack(core.Style{FlexGrow: 1, Gap: 0, Background: appBackground},
			hstack(core.Style{Padding: core.Symmetric(14, 24), Gap: 10, Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: appBorder}, Background: appSurface},
				core.Text{Content: pageTitle(current), Style: core.Style{FontSize: 20, FontWeight: core.FontWeightSemibold}}, spacer(),
				button(label("主题", "Theme"), "toggle-theme", ui.ButtonGhost, func() { toggleAppearance(cx, state) }),
				button(label("语言", "Language"), "toggle-language", ui.ButtonGhost, func() {
					update(state, func(v *appState) {
						if v.language == "zh-CN" {
							v.language = "en"
						} else {
							v.language = "zh-CN"
						}
					})
				}),
				button(label("退出", "Sign out"), "logout", ui.ButtonGhost, func() {
					update(state, func(v *appState) {
						*v = appState{server: v.server, page: pageHome, language: v.language, appearance: v.appearance, theme: v.theme, mode: modeAlwaysAsk}
					})
				}),
			),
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
			hstack(core.Style{Width: core.Pct(100), Padding: core.Symmetric(6, 8), Gap: 4, Background: appSurface, Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: appBorder}}, mobileNav...),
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
		modelNodes = append(modelNodes, button(name, "model-"+safeID(model.Name), ui.ButtonGhost, func() { update(state, func(v *appState) { v.model = model.Name; v.cost = nil }) }))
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
					if snapshot.cost == nil {
						return snapshot, errors.New("发送前必须成功取得成本预览")
					}
					if snapshot.cost.Decision != "allow" {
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
						return snapshot, err
					}
					snapshot.cloudMessages = append(history, ChatMessage{Role: "assistant", Content: answer})
					snapshot.draft, snapshot.cost = "", nil
					return snapshot, nil
				})
			}),
		),
		panel(label("成本预览", "Cost preview"), previewNodes...),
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
					result, err := remoteCall(snapshot, manager.Request{Action: "session.list", ManagerID: item.ID})
					if err != nil {
						return snapshot, err
					}
					snapshot.sessions, snapshot.messages, snapshot.approvals = result.Sessions, nil, nil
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
		panel(label("管理客户端", "Manager clients"), vstack(core.Style{Gap: 6}, managerNodes...), button(label("刷新管理器和会话", "Refresh managers and sessions"), "refresh-remote", ui.ButtonSecondary, func() { async(refreshRemote) })),
		panel(label("会话列表", "Sessions"), vstack(core.Style{Gap: 5}, sessionNodes...)),
	)
	detailPanel := vstack(core.Style{FlexGrow: 1, Gap: 14},
		panel(label("远端会话历史", "Remote session history"), core.Text{Content: label("远端数据 · 通过节点管理器读取，不是云端聊天；应用层加密状态取决于已部署的节点 Connector", "Remote data · read through the device manager, not cloud chat; application-layer encryption depends on the deployed node connector"), Style: mutedStyle()}, core.Scroll{Style: core.Style{FlexGrow: 1, Height: core.Pt(300), Gap: 8}, Children: messageNodes}, remoteComposer(cx, s, state, async, remoteCall)),
		panel(label("审批", "Approvals"), vstack(core.Style{Gap: 8}, approvalNodes...)),
	)
	if cx.Env().Window().Width < 760 {
		return vstack(core.Style{FlexGrow: 1, Gap: 14}, listPanel, detailPanel)
	}
	return hstack(core.Style{FlexGrow: 1, Gap: 14, AlignItems: core.AlignStart}, listPanel, detailPanel)
}

func remoteComposer(cx *core.Scope, s appState, state *core.Signal[appState], async func(func(appState) (appState, error)), remoteCall func(appState, manager.Request) (manager.Result, error)) core.Node {
	label := func(zh, en string) string { return localized(s, zh, en) }
	draft := core.NewSignal(cx, s.draft)
	mode := core.NewSignal(cx, s.mode)
	if s.sessionID == "" {
		return vstack(core.Style{Gap: 8}, field(label("新会话目标", "New session prompt"), "new-session-text", draft.Get, draft.Set, label("输入新任务目标…", "Enter a task…"), false),
			modePicker(s, mode),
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
	return vstack(core.Style{Gap: 8}, field(label("回复", "Reply"), "remote-reply", draft.Get, draft.Set, label("输入要发送给远端管理器的回复…", "Reply to the remote manager…"), false),
		hstack(core.Style{Gap: 8},
			button(label("发送回复", "Send reply"), "remote-send", ui.ButtonPrimary, func() {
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
		modePicker(s, mode),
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
					v.deviceID = device.ID
					v.managers = nil
					v.sessions = nil
					v.messages = nil
					v.approvals = nil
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
	connectionPanel := panel(label("节点管理器连接", "Device manager connection"),
		core.Text{Content: label("Manager Connector 密钥由节点本地保管。NSGo 客户端与云端 Relay 不会存储或传输该密钥。", "The node retains its Manager Connector secret locally. Neither NSGo nor the cloud relay stores or transmits that secret."), Style: mutedStyle()},
		field(label("当前节点 ID", "Selected device ID"), "device-id", deviceID.Get, deviceID.Set, label("先从左侧选择节点", "Select a device from the list"), false),
		button(label("发现管理客户端", "Discover managers"), "discover-managers", ui.ButtonPrimary, func() {
			update(state, func(v *appState) { v.deviceID = deviceID.GetUntracked() })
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
				update(state, func(v *appState) {
					if v.language == "zh-CN" {
						v.language = "en"
					} else {
						v.language = "zh-CN"
					}
				})
			})),
			core.Text{Content: fmt.Sprintf("%s · %s · %s", s.appearance, s.theme, s.language), Style: mutedStyle()},
		),
		panel(label("服务端连接", "Server connection"), core.Text{Content: s.server}, core.Text{Content: label("账号令牌仅保存在进程内存；应用退出后需要重新登录。", "The account token stays in process memory; sign in again after restarting."), Style: mutedStyle()}),
		panel(label("数据边界", "Data boundaries"), core.Text{Content: label("云端聊天通过 /v1/chat/completions；远端管理通过 manager.Call 连接节点。两种会话不会混合。", "Cloud chat uses /v1/chat/completions; remote management uses manager.Call to reach the device. They remain separate."), Style: mutedStyle()}),
	)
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

func toggleAppearance(cx *core.Scope, state *core.Signal[appState]) {
	update(state, func(v *appState) {
		if v.appearance == "dark" {
			v.appearance = "light"
			setAppColors(false)
			cx.SetAppearance(core.AppearanceLight)
		} else {
			v.appearance = "dark"
			setAppColors(true)
			cx.SetAppearance(core.AppearanceDark)
		}
	})
}

func toggleTheme(cx *core.Scope, state *core.Signal[appState]) {
	update(state, func(v *appState) {
		theme := core.DefaultTheme().Clone()
		if v.theme == "ocean" {
			v.theme = "amber"
			theme.Light.SetColor("accent", core.RGB(0x9a6428))
			theme.Dark.SetColor("accent", core.RGB(0xe5aa54))
			theme.Light.SetColor("accentText", core.RGB(0xffffff))
			theme.Dark.SetColor("accentText", core.RGB(0x19140c))
		} else {
			v.theme = "ocean"
			theme.Light.SetColor("accent", core.RGB(0x4969c7))
			theme.Dark.SetColor("accent", core.RGB(0x7792ed))
			theme.Light.SetColor("accentText", core.RGB(0xffffff))
			theme.Dark.SetColor("accentText", core.RGB(0x10182f))
		}
		cx.SetTheme(theme)
	})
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
