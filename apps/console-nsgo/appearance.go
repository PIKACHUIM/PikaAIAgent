package main

import (
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"slices"
)

var themeNames = []string{"executive", "minimal", "tech", "gold", "cute", "glass"}

type visualPreset struct {
	light, dark, bg, night uint32
	radius, gap            float32
}

var presets = map[string]visualPreset{
	"executive": {0x147caf, 0x42c5ec, 0xf0f5fa, 0x081422, 8, 12},
	"minimal":   {0x1677ff, 0x69a9ff, 0xf5f7fa, 0x141a22, 6, 10},
	"tech":      {0x0862d4, 0x54bcff, 0xedf5ff, 0x081423, 0, 7},
	"gold":      {0x986000, 0xffb020, 0xf7f8fa, 0x0b1220, 10, 12},
	"cute":      {0x187863, 0x7bdfbc, 0xedf9f3, 0x10231e, 20, 14},
	"glass":     {0x435ac7, 0xa5b7ff, 0xeaf0fb, 0x10182d, 24, 14},
}
var currentPreset = presets["executive"]

func initStyles(cx *core.Scope) appState {
	s := appState{server: defaultServerURL(), page: pageHome, language: "zh-CN", appearance: "system", theme: "executive", mode: modeAlwaysAsk}
	storage := cx.Storage()
	if v, ok := storage.GetItem("sahayi.theme"); ok && slices.Contains(themeNames, v) {
		s.theme = v
	}
	if v, ok := storage.GetItem("sahayi.language"); ok && v == "en" {
		s.language = v
	}
	if v, ok := storage.GetItem("sahayi.appearance"); ok && (v == "dark" || v == "light") {
		s.appearance = v
	}
	applyStyles(cx, s)
	return s
}
func applyStyles(cx *core.Scope, s appState) {
	mode := core.AppearanceSystem
	switch s.appearance {
	case "light":
		mode = core.AppearanceLight
	case "dark":
		mode = core.AppearanceDark
	}
	cx.SetAppearance(mode)
	p, ok := presets[s.theme]
	if !ok {
		p = presets["executive"]
	}
	currentPreset = p
	theme := core.DefaultTheme().Clone()
	theme.Light.SetColor("accent", core.RGB(p.light))
	theme.Dark.SetColor("accent", core.RGB(p.dark))
	theme.Light.SetColor("accentText", core.RGB(0xffffff))
	theme.Dark.SetColor("accentText", core.RGB(0x081422))
	cx.SetTheme(theme)
	paintSurface(cx.Dark())
}
func paintSurface(dark bool) {
	setAppColors(dark)
	appBackground = core.RGB(currentPreset.bg)
	if dark {
		appBackground = core.RGB(currentPreset.night)
	}
}
func toggleAppearance(cx *core.Scope, state *core.Signal[appState]) {
	update(state, func(s *appState) {
		switch s.appearance {
		case "system":
			s.appearance = "dark"
		case "dark":
			s.appearance = "light"
		default:
			s.appearance = "system"
		}
		cx.Storage().SetItem("sahayi.appearance", s.appearance)
		applyStyles(cx, *s)
	})
}
func toggleTheme(cx *core.Scope, state *core.Signal[appState]) {
	update(state, func(s *appState) {
		s.theme = themeNames[(slices.Index(themeNames, s.theme)+1)%len(themeNames)]
		cx.Storage().SetItem("sahayi.theme", s.theme)
		applyStyles(cx, *s)
	})
}
func toggleLanguage(cx *core.Scope, state *core.Signal[appState]) {
	update(state, func(s *appState) {
		if s.language == "en" {
			s.language = "zh-CN"
		} else {
			s.language = "en"
		}
		cx.Storage().SetItem("sahayi.language", s.language)
	})
}
func headerBar(cx *core.Scope, s appState, state *core.Signal[appState]) core.Node {
	icon := func(id, zh, en string, glyph *core.SVG, fn func()) core.Node {
		return ui.IconButton{TestID: id, Label: localized(s, zh, en), Icon: func() *core.SVG { return glyph }, Size: 36, OnPress: fn}
	}
	mode := lucide.Monitor()
	if s.appearance == "light" {
		mode = lucide.Sun()
	} else if s.appearance == "dark" {
		mode = lucide.Moon()
	}
	return hstack(core.Style{Padding: core.Symmetric(9, 12), Gap: 4, AlignItems: core.AlignCenter, Background: appSurface, Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: appBorder}},
		core.Text{Content: pageTitle(s), Style: core.Style{FlexGrow: 1, FontSize: 17, FontWeight: core.FontWeightSemibold}},
		icon("header-theme", "外观主题", "Theme", lucide.Palette(), func() { toggleTheme(cx, state) }), icon("header-appearance", "明暗模式", "Appearance", mode, func() { toggleAppearance(cx, state) }), icon("header-language", "切换语言", "Language", lucide.Languages(), func() { toggleLanguage(cx, state) }), icon("header-settings", "设置", "Settings", lucide.Settings(), func() { update(state, func(v *appState) { v.page = pageSettings }) }), icon("logout", "退出登录", "Sign out", lucide.LogOut(), func() {
			update(state, func(v *appState) {
				*v = appState{server: v.server, page: pageHome, language: v.language, appearance: v.appearance, theme: v.theme, mode: modeAlwaysAsk}
			})
		}))
}
