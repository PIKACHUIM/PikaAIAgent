package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"sahayiai/remote/manager"
)

func TestMain(m *testing.M) { nsgotest.Main(m) }

func TestSignInAndAuthenticatedModels(t *testing.T) {
	var gotAuthorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/auth/signin":
			var input map[string]string
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input["email"] != "ada@example.com" || input["password"] != "correct horse" {
				t.Errorf("signin body = %#v, err = %v", input, err)
			}
			_ = json.NewEncoder(w).Encode(TokenResponse{AccessToken: "test-access", User: User{Email: "ada@example.com"}})
		case "/api/user/models":
			gotAuthorization = r.Header.Get("Authorization")
			_ = json.NewEncoder(w).Encode(map[string]any{"models": []Model{{ID: "model-id", Name: "provider/model", DisplayName: "Model", Capabilities: ModelCaps{Chat: true}}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	api, err := NewAPIClient(server.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	signedIn, err := api.SignIn(context.Background(), "ada@example.com", "correct horse")
	if err != nil {
		t.Fatal(err)
	}
	models, err := api.WithToken(signedIn.AccessToken).Models(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if gotAuthorization != "Bearer test-access" {
		t.Fatalf("authorization = %q", gotAuthorization)
	}
	if len(models) != 1 || models[0].Name != "provider/model" || !models[0].Capabilities.Chat {
		t.Fatalf("models = %#v", models)
	}
}

func TestCreatePairingUsesAuthenticatedBodylessRequest(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/remote/v1/pairings" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer account-token" {
			t.Errorf("authorization = %q", r.Header.Get("Authorization"))
		}
		if r.ContentLength != 0 {
			t.Errorf("pairing request unexpectedly has content length %d", r.ContentLength)
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"code":"one-time","expires_at":"later"}`))
	}))
	defer server.Close()
	api, err := NewAPIClient(server.URL, "account-token")
	if err != nil {
		t.Fatal(err)
	}
	pairing, err := api.CreatePairing(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if pairing.Code != "one-time" {
		t.Fatalf("pairing = %#v", pairing)
	}
}

func TestCostPreviewAndCloudChatUseSeparateContracts(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer access" {
			t.Errorf("authorization = %q", r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/api/user/cost-preview":
			var input map[string]any
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Error(err)
			}
			if input["model"] != "provider/model" || input["message"] != "hello" {
				t.Errorf("cost request = %#v", input)
			}
			_ = json.NewEncoder(w).Encode(CostPreview{Model: "provider/model", Provider: "provider", InputTokens: 4, OutputTokens: 8, MinMicros: 10, MaxMicros: 20, Decision: "allow"})
		case "/v1/chat/completions":
			var input struct {
				Model    string        `json:"model"`
				Messages []ChatMessage `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Error(err)
			}
			if input.Model != "provider/model" || len(input.Messages) != 1 || input.Messages[0].Content != "hello" {
				t.Errorf("chat request = %#v", input)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": ChatMessage{Role: "assistant", Content: "world"}}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	api, err := NewAPIClient(server.URL, "access")
	if err != nil {
		t.Fatal(err)
	}
	preview, err := api.Cost(context.Background(), "provider/model", "hello", 512)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Decision != "allow" || preview.MaxMicros != 20 {
		t.Fatalf("preview = %#v", preview)
	}
	answer, err := api.Chat(context.Background(), "provider/model", []ChatMessage{{Role: "user", Content: "hello"}}, 512)
	if err != nil {
		t.Fatal(err)
	}
	if answer != "world" {
		t.Fatalf("answer = %q", answer)
	}
}

func TestCostPreviewUnsupportedIsExplicitButBudgetRejectionIsNot(t *testing.T) {
	if !costPreviewUnsupported(APIResponseError{StatusCode: http.StatusNotFound, Message: "missing"}) {
		t.Fatal("expected missing preview endpoint to be identified")
	}
	if costPreviewUnsupported(APIResponseError{StatusCode: http.StatusForbidden, Message: "budget rejected"}) {
		t.Fatal("budget rejection must not be treated as an unsupported preview")
	}
}

func TestAPIBaseRejectsInsecureRemoteAndInvalidPaths(t *testing.T) {
	if _, err := NewAPIClient("http://example.com", ""); err == nil {
		t.Fatal("expected non-loopback HTTP to be rejected")
	}
	if _, err := NewAPIClient("https://user:pass@example.com", ""); err == nil {
		t.Fatal("expected userinfo to be rejected")
	}
	api, err := NewAPIClient("http://127.0.0.1:8787", "")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := api.endpoint("/api/projects/a%2Fb?state=open&name=a%20b"); err != nil || got != "http://127.0.0.1:8787/api/projects/a%2Fb?state=open&name=a%20b" {
		t.Fatalf("escaped endpoint: %s, %v", got, err)
	}
	if _, err := api.endpoint("//attacker.example/path"); err == nil {
		t.Fatal("expected network-path reference to be rejected")
	}
}

func TestNewPKCEUsesS256Challenge(t *testing.T) {
	verifier, challenge, err := NewPKCE()
	if err != nil {
		t.Fatal(err)
	}
	if len(verifier) != 43 {
		t.Fatalf("verifier length = %d", len(verifier))
	}
	hash := sha256.Sum256([]byte(verifier))
	want := base64.RawURLEncoding.EncodeToString(hash[:])
	if challenge != want {
		t.Fatalf("challenge = %q, want %q", challenge, want)
	}
}

func TestOIDCExchangeKeepsVerifierOutOfAuthorizationURL(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/auth/oidc/exchange" {
			http.NotFound(w, r)
			return
		}
		var input map[string]string
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
		}
		if input["code"] != "one-time-code" || input["code_verifier"] != "private-verifier" {
			t.Errorf("exchange body = %#v", input)
		}
		_ = json.NewEncoder(w).Encode(TokenResponse{AccessToken: "access"})
	}))
	defer server.Close()
	api, err := NewAPIClient(server.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	startURL, err := api.OIDCStartURL("provider", "public-challenge")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(startURL)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Query().Get("provider") != "provider" || parsed.Query().Get("code_challenge") != "public-challenge" || parsed.Query().Has("code_verifier") {
		t.Fatalf("OIDC start URL leaked verifier or is incomplete: %q", startURL)
	}
	result, err := api.ExchangeOIDC(context.Background(), "one-time-code", "private-verifier")
	if err != nil {
		t.Fatal(err)
	}
	if result.AccessToken != "access" {
		t.Fatalf("token response = %#v", result)
	}
}

func TestChatModelsOnlyIncludesNamedChatModels(t *testing.T) {
	models := chatModels([]Model{{Name: "chat", Capabilities: ModelCaps{Chat: true}}, {Name: "image", Capabilities: ModelCaps{}}, {Name: "", Capabilities: ModelCaps{Chat: true}}})
	if len(models) != 1 || models[0].Name != "chat" {
		t.Fatalf("chatModels = %#v", models)
	}
}

func TestManagerCapabilityGating(t *testing.T) {
	managers := []manager.Manifest{{ID: "modelhub", Provider: "sahayi", Capabilities: []string{"model.list", "model.switch"}}, {ID: "readonly", Provider: "orca", Capabilities: []string{"session.list", "session.read"}}}
	if !managerHasCapability(managers, "modelhub", "model.list") || !managerHasCapability(managers, "modelhub", "model.switch") {
		t.Fatal("modelhub capabilities were not recognized")
	}
	if managerHasCapability(managers, "modelhub", "session.list") || managerHasCapability(managers, "readonly", "session.send") {
		t.Fatal("undeclared capability was enabled")
	}
	if managerProvider(managers, "readonly") != "orca" || managerProvider(managers, "missing") != "" {
		t.Fatal("manager provider lookup failed")
	}
}

func TestDefaultServerURLsAreNotHardcodedPublicHosts(t *testing.T) {
	if strings.Contains(defaultServerURL(), "aiwork.524228.xyz") {
		t.Fatal("default server URL must not embed a public deployment host")
	}
}

func TestNormalizeModeDoesNotAllowHighRiskModes(t *testing.T) {
	for _, value := range []string{"always_ask", "accept_edits", "plan", "auto", "dont_ask"} {
		if got := normalizeMode(value); got != value {
			t.Errorf("normalizeMode(%q) = %q", value, got)
		}
	}
	for _, value := range []string{"bypass_permissions", "full_access", "unknown"} {
		if got := normalizeMode(value); got != modeAlwaysAsk {
			t.Errorf("normalizeMode(%q) = %q", value, got)
		}
	}
}

func TestLoginLoadsNativeWorkspace(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" && r.URL.Path != "/api/auth/signin" {
			t.Errorf("missing authorization on %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/api/auth/signin":
			_ = json.NewEncoder(w).Encode(TokenResponse{AccessToken: "session-token"})
		case "/api/user/me":
			_ = json.NewEncoder(w).Encode(map[string]any{"user": User{Email: "ada@example.com", Username: "Ada"}})
		case "/api/user/models":
			_ = json.NewEncoder(w).Encode(map[string]any{"models": []Model{{Name: "provider/chat", DisplayName: "Chat", Capabilities: ModelCaps{Chat: true}}}})
		case "/api/remote/v1/devices":
			_ = json.NewEncoder(w).Encode(map[string]any{"devices": []Device{}})
		case "/api/user/cost-preview":
			_ = json.NewEncoder(w).Encode(CostPreview{Model: "provider/chat", Provider: "provider", InputTokens: 2, OutputTokens: 4, MinMicros: 1, MaxMicros: 2, Decision: "allow"})
		case "/v1/chat/completions":
			var input struct {
				Model    string        `json:"model"`
				Messages []ChatMessage `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Error(err)
			}
			if input.Model != "provider/chat" || len(input.Messages) != 1 || input.Messages[0].Content != "hello" {
				t.Errorf("chat request = %#v", input)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": ChatMessage{Role: "assistant", Content: "world"}}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	app := nsgotest.Start(t, Root)
	app.Focus("id:server")
	app.Key("mod+a")
	app.Type("id:server", server.URL)
	app.Type("id:email", "ada@example.com")
	app.Type("id:password", "correct horse")
	app.Press("id:signin")
	app.WaitFor("id:mobile-nav-workbench", 3*time.Second)
	if !app.Exists("text:Chat") {
		t.Fatal("model list was not rendered after successful sign-in")
	}
	if !app.Exists("text:ada@example.com") {
		t.Fatal("authenticated user was not rendered")
	}
	app.Type("id:cloud-draft", "hello")
	app.Press("id:cost-preview")
	app.WaitFor("text:provider · provider/chat · 2 → 4 tokens", 3*time.Second)
	app.Press("id:cloud-send")
	app.WaitFor("text:world", 3*time.Second)
	app.Press("id:mobile-nav-sessions")
	app.WaitFor("text:当前管理器未声明 session.start 能力。", time.Second)
	if app.Exists("id:permission-mode-plan") {
		t.Fatal("permission controls appeared without a selected manager capability")
	}
	app.Press("id:mobile-nav-projects")
	app.WaitFor("id:integration-refresh-approvals", time.Second)
	app.Press("id:mobile-nav-tools")
	app.WaitFor("id:market-refresh", time.Second)
	app.Press("id:mobile-nav-nodes")
	app.Type("id:device-id", "local-node")
	app.Press("id:discover-managers")
	app.WaitFor("text:请先为当前节点输入端到端配对密钥，或在节点设置中明确选择信任服务器（将降低隐私保护）", time.Second)
	app.Press("id:mobile-nav-modelhub")
	app.WaitFor("text:请先在节点页选择节点并发现管理客户端。", time.Second)
	if app.Exists("id:mobile-nav-settings") || !app.Exists("id:header-language") || !app.Exists("id:header-theme") {
		t.Fatal("duplicate settings or missing quick controls")
	}
	app.Press("id:header-settings")
	if !app.Exists("id:appearance-setting") || !app.Exists("id:theme-setting") || !app.Exists("id:language-setting") {
		t.Fatal("appearance, theme or language setting is not available")
	}
}

func TestModelHubWorkerUI(t *testing.T) {
	device := os.Getenv("SAHAYI_TEST_UI_DEVICE")
	if device == "" {
		t.Skip("requires test-manager-relay.mjs")
	}
	server := os.Getenv("SAHAYI_TEST_MANAGER_WORKER")
	u, err := url.Parse(server)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil {
		t.Fatal("expected loopback harness")
	}
	app := nsgotest.Start(t, Root)
	app.Focus("id:server")
	app.Key("mod+a")
	app.Type("id:server", server)
	app.Type("id:email", "fixture@example.test")
	app.Type("id:password", os.Getenv("SAHAYI_TEST_MANAGER_OWNER"))
	app.Press("id:signin")
	app.WaitFor("id:mobile-nav-nodes", 3*time.Second)
	app.Press("id:mobile-nav-nodes")
	app.Type("id:device-id", device)
	app.Type("id:node-pairing-key", os.Getenv("SAHAYI_TEST_UI_PAIRING"))
	app.Press("id:discover-managers")
	app.WaitFor("text:已发现 1 个管理客户端", 4*time.Second)
	app.Press("id:mobile-nav-modelhub")
	app.WaitFor("text:备用 · profile · 当前", time.Second)
	app.Press("id:model-switch-test")
	app.Press("id:accept-model-switch")
	app.WaitFor("text:工作区 · profile · 当前", 4*time.Second)
}

func TestModelHubRequiresConfirmationAndRefreshes(t *testing.T) {
	var calls []string
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		s := appState{deviceID: "node", managerID: "profiles", mode: modeAlwaysAsk,
			managers:      []manager.Manifest{{ID: "profiles", Capabilities: []string{"model.list", "model.switch"}}},
			managerModels: []manager.ModelOption{{ID: "work", Name: "Work", Kind: "profile"}, {ID: "cloud", Kind: "model"}},
		}
		state := core.NewSignalFunc(cx, s, func(a, b appState) bool { return false })
		return modelHubPage(s, state, func(fn func(appState) (appState, error)) {
			if _, err := fn(state.GetUntracked()); err != nil {
				t.Error(err)
			}
		}, func(_ appState, req manager.Request) (manager.Result, error) {
			if req.ManagerID != "profiles" || req.Action == "model.switch" && (req.ProfileID != "work" || req.Mode != modeAlwaysAsk) {
				t.Errorf("request: %+v", req)
			}
			calls = append(calls, req.Action)
			return manager.Result{}, nil
		})
	})
	if app.Exists("id:model-switch-cloud") {
		t.Fatal("non-profile model is writable")
	}
	app.Press("id:model-switch-work")
	app.Press("id:cancel-model-switch")
	if len(calls) != 0 {
		t.Fatal("cancelled switch made a request")
	}
	app.Press("id:model-switch-work")
	app.Press("id:accept-model-switch")
	if strings.Join(calls, ",") != "model.switch,model.list" {
		t.Fatalf("calls = %v", calls)
	}
}

func TestRootShowsNativeSignIn(t *testing.T) {
	app := nsgotest.Start(t, Root)
	if !app.Exists("id:signin") {
		t.Fatal("sign-in action is not visible")
	}
	if !app.Exists("id:server") || !app.Exists("id:email") || !app.Exists("id:password") {
		t.Fatal("sign-in fields are incomplete")
	}
}

func TestResponseErrorPreservesServerMessage(t *testing.T) {
	response := &http.Response{StatusCode: http.StatusTooManyRequests, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"budget_exceeded","message":"Budget limit reached"}}`))}
	if got := responseError(response).Error(); !strings.Contains(got, "Budget limit reached") {
		t.Fatalf("error = %q", got)
	}
}
