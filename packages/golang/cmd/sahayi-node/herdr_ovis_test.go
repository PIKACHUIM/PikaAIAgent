package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// SAHAYI_HERDR_OVIS_TEST=1 go test -run '^TestHerdrOvisInterop$' -count=1 -v
// Requires vendor-verified hc and ovis-server binaries on PATH. Run in a disposable
// OS account/CI runner: hc may import the OS user's login environment on startup.
func TestHerdrOvisInterop(t *testing.T) {
	if os.Getenv("SAHAYI_HERDR_OVIS_TEST") != "1" {
		t.Skip("set SAHAYI_HERDR_OVIS_TEST=1 on an isolated runner with hc and ovis-server")
	}
	hc, err := exec.LookPath("hc")
	if err != nil {
		t.Fatal(err)
	}
	ovis, err := exec.LookPath("ovis-server")
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	marker := "sahayi-" + strings.ToLower(rand.Text()[:12])
	token := rand.Text()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().(*net.TCPAddr)
	l.Close()
	// Remove inherited selectors and credentials before starting either binary.
	for _, item := range os.Environ() {
		k, _, _ := strings.Cut(item, "=")
		switch strings.ToUpper(k) {
		case "PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "USER", "USERNAME", "SHELL":
			continue
		}
		t.Setenv(k, "")
	}
	for _, k := range []string{"HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "TMP", "TEMP", "TMPDIR", "OVIS_STATE_DIR"} {
		dir := filepath.Join(root, strings.ToLower(k))
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		t.Setenv(k, dir)
	}
	for k, v := range map[string]string{"HC_SESSION": marker, "OVIS_HC_BIN": hc, "OVIS_RUNTIME": "herdr-core", "OVIS_TELEMETRY": "0", "OVIS_AUTO_UPDATE": "0", "OVIS_TOKEN": token, "HOST": "127.0.0.1", "PORT": fmt.Sprint(addr.Port)} {
		t.Setenv(k, v)
	}
	invoke := func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, hc, args...)
		cmd.Dir = root
		cmd.WaitDelay = time.Second
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	if s, e := invoke("server", "start"); e != nil {
		t.Fatal(s, e)
	}
	defer func() {
		if s, e := invoke("server", "stop"); e != nil {
			t.Error(s, e)
		}
	}()
	if s, e := invoke("run", "--bg", "--name", marker, "--cwd", root, "--", exe, "-test.run=^TestLiveTerminalFixture$", "--", marker); e != nil {
		t.Fatal(s, e)
	}
	defer invoke("kill", marker)
	var list struct {
		Terminals []herdrTerminal `json:"terminals"`
	}
	if err := herdrRPC(t.Context(), "terminal.list", map[string]bool{}, &list); err != nil {
		t.Fatal(err)
	}
	_, sessions := visibleSessions("device", "herdr-core", []string{root}, list.Terminals)
	if len(sessions) != 1 || sessions[0].address == "" {
		t.Fatalf("wanted one visible fixture, got %+v", sessions)
	}
	session := sessions[0]
	read := func() string {
		var r struct {
			Text string `json:"text"`
		}
		if err := herdrRPC(t.Context(), "terminal.read", map[string]any{"terminal": session.address, "lines": 0}, &r); err != nil {
			t.Fatal(err)
		}
		return r.Text
	}
	eventually(t, func() bool { return strings.Contains(read(), "ready-"+marker) })
	ctx, cancel := context.WithCancel(t.Context())
	cmd := exec.CommandContext(ctx, ovis, "serve")
	cmd.Dir = root
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	endpoint := "http://" + addr.String()
	client := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(path string, out any) bool {
		req, err := http.NewRequestWithContext(ctx, "GET", endpoint+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		defer res.Body.Close()
		return res.StatusCode == 200 && json.NewDecoder(res.Body).Decode(out) == nil
	}
	var pane string
	eventually(t, func() bool {
		var data struct {
			Snapshot struct {
				Panes []struct {
					ID string `json:"pane_id"`
				} `json:"panes"`
			} `json:"snapshot"`
		}
		if !get("/api/session", &data) || len(data.Snapshot.Panes) != 1 {
			return false
		}
		pane = data.Snapshot.Panes[0].ID
		return pane != ""
	})
	screen := func(want string) bool {
		var r struct {
			Read struct {
				Text string `json:"text"`
			} `json:"read"`
		}
		return get("/api/pane/read?source=visible&format=text&pane_id="+url.QueryEscape(pane), &r) && strings.Contains(r.Read.Text, want)
	}
	eventually(t, func() bool { return screen("ready-" + marker) })
	if out, err := invoke("send", session.address, "continue"); err != nil {
		t.Fatal(out, err)
	}
	eventually(t, func() bool { return screen("continued-"+marker) && strings.Contains(read(), "continued-"+marker) })
	t.Logf("same terminal after independent reads: hc=%s ovis=%s session_id=%s", session.address, pane, session.SessionID)
}

func eventually(t *testing.T, ready func() bool) {
	t.Helper()
	limit := time.NewTimer(15 * time.Second)
	defer limit.Stop()
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	for {
		if ready() {
			return
		}
		select {
		case <-limit.C:
			t.Fatal("real runtime did not return expected fixture content before deadline")
		case <-tick.C:
		}
	}
}
func TestLiveTerminalFixture(t *testing.T) {
	marker := os.Args[len(os.Args)-1]
	if !strings.HasPrefix(marker, "sahayi-") {
		t.Skip("child of real hc only")
	}
	fmt.Println("ready-" + marker)
	var input string
	if _, err := fmt.Scanln(&input); err == nil && input == "continue" {
		fmt.Println("continued-" + marker)
	}
	<-time.After(45 * time.Second)
}
func TestHerdrAddressScope(t *testing.T) {
	for _, s := range []string{"t7", "t1b"} {
		if !localTerminal.MatchString(s) {
			t.Errorf("missing local address %q", s)
		}
	}
	for _, s := range []string{"host/t1b", "t1b/../t1", "t", "test"} {
		if localTerminal.MatchString(s) {
			t.Errorf("unexpected address %q", s)
		}
	}
}
