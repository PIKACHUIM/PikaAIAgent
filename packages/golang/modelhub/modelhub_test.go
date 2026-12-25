package modelhub

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestGatewayUsesOnlyDocumentedReadOnlyEndpoints(t *testing.T) {
	var got []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Method+" "+r.URL.RequestURI())
		switch r.URL.Path {
		case "/api/hello":
			_, _ = w.Write([]byte(`{"name":"magpie","version":"test"}`))
		case "/v1/models":
			if r.URL.Query().Get("kind") != "chat,image" {
				t.Errorf("missing kinds: %v", r.URL.Query())
			}
			_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"provider/model","display_name":"Model","owned_by":"provider","reasoning":true,"reasoning_levels":["low","high"],"context_window":32768,"modalities":{"input":["text"]}}]}`))
		case "/v1/magpie/route":
			if r.URL.Query().Get("session") != "private-session" {
				t.Errorf("unexpected session: %v", r.URL.Query())
			}
			_, _ = w.Write([]byte(`{"session":"private-session","seq":7,"route":{"group":"coding","model":"provider/model","tries":[]}}`))
		case "/v1/magpie/quotas":
			_, _ = w.Write([]byte(`{"object":"list","data":[{"provider":"provider","kind":"subscription","pin":"provider/account-id","on":true,"windows":[{"name":"week","used":20,"remaining":80}]}]}`))
		case "/v1/magpie/usage":
			_, _ = w.Write([]byte(`{"calls":12,"errors":1,"input":100,"output":200,"cost":0.25}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	gateway, err := NewGateway(server.URL+"/v1", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	info, err := gateway.Discover(t.Context())
	if err != nil || info.Version != "test" {
		t.Fatalf("discover: %#v %v", info, err)
	}
	models, err := gateway.Models(t.Context(), "chat", "image")
	if err != nil || len(models) != 1 || models[0].ContextWindow != 32768 {
		t.Fatalf("models: %#v %v", models, err)
	}
	route, err := gateway.Route(t.Context(), "private-session")
	if err != nil || route.Sequence != 7 {
		t.Fatalf("route: %#v %v", route, err)
	}
	quotas, err := gateway.Quotas(t.Context())
	if err != nil || len(quotas) != 1 || quotas[0].Windows[0].Remaining != 80 {
		t.Fatalf("quotas: %#v %v", quotas, err)
	}
	usage, err := gateway.Usage(t.Context(), "30d")
	if err != nil || usage.Calls != 12 || usage.Cost != 0.25 {
		t.Fatalf("usage: %#v %v", usage, err)
	}
	for _, req := range got {
		if !strings.HasPrefix(req, "GET ") {
			t.Fatalf("read-only adapter attempted %q", req)
		}
	}
}

func TestGatewayRejectsNonLoopbackAndWrongService(t *testing.T) {
	if _, err := NewGateway("https://api.example.com", nil); err == nil {
		t.Fatal("remote gateway must be rejected")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"name":"not-magpie"}`)) }))
	defer server.Close()
	gateway, err := NewGateway(server.URL, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = gateway.Discover(t.Context()); err == nil {
		t.Fatal("unidentified endpoint must be rejected")
	}
}

func TestGatewayDoesNotFollowRedirects(t *testing.T) {
	followed := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/hello" {
			http.Redirect(w, r, "/collect", http.StatusFound)
			return
		}
		followed = true
		_, _ = w.Write([]byte(`{"name":"magpie"}`))
	}))
	defer server.Close()
	gateway, err := NewGateway(server.URL, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gateway.Discover(t.Context()); err == nil {
		t.Fatal("redirect response must not be treated as gateway discovery")
	}
	if followed {
		t.Fatal("gateway client followed a redirect")
	}
}

func TestMagpieCLIValidatesAndUsesOfficialCommandsWithoutShellOrSecrets(t *testing.T) {
	var calls [][]string
	runner := CommandRunner{Binary: "magpie-test", Exec: func(_ context.Context, bin string, args ...string) ([]byte, error) {
		if bin != "magpie-test" {
			t.Fatalf("unexpected binary %q", bin)
		}
		calls = append(calls, append([]string(nil), args...))
		return []byte("ok"), nil
	}}
	cli := MagpieCLI{Runner: runner}
	if _, err := cli.AddProvider(t.Context(), ProviderSpec{ID: "local", Endpoint: "http://127.0.0.1:9000/v1", Models: []string{"model"}, Fallback: []string{"other/model", "third/model"}}, true); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[0][0] != "provider" || calls[1][1] != "fallback" || !reflect.DeepEqual(calls[1][3:], []string{"other/model", "third/model"}) {
		t.Fatalf("unexpected official CLI call sequence: %#v", calls)
	}
	if _, err := cli.SetGroup(t.Context(), RoutingGroupSpec{ID: "coding", Models: []string{"local/model"}, Routing: "order", Stays: "session"}, true); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(calls[2], " "); got != "group add coding models=local/model routing=order stays=session" {
		t.Fatalf("unexpected group command: %q", got)
	}
	if _, err := cli.AddProvider(t.Context(), ProviderSpec{ID: "bad", Endpoint: "file:///tmp/key"}, true); err == nil {
		t.Fatal("non-HTTP endpoint accepted")
	}
	if _, err := cli.SetGroup(t.Context(), RoutingGroupSpec{ID: "g", Models: []string{"m"}, Routing: "shell;evil"}, true); err == nil {
		t.Fatal("unexpected route syntax accepted")
	}
}

func storeTestRoot(t *testing.T) string {
	t.Helper()
	// macOS can place TMPDIR under /var, a symlink to /private/var.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "sahayi")
}

func TestStoreRequiresConfirmationAndBackfillsInPlace(t *testing.T) {
	path := filepath.Join(storeTestRoot(t), "models.json")
	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	first := Profile{ID: "work", Name: "Work", Providers: []ProviderConfig{{ID: "openai", Name: "OpenAI", Endpoint: "https://api.example/v1", SecretRef: "vault://openai"}}, MCP: []MCPConfig{{ID: "fetch", Apps: []string{"claude"}, Config: json.RawMessage(`{"command":"uvx","args":["fetch"]}`)}}, Skills: []SkillConfig{{ID: "review", Repository: "owner/review"}}, Prompts: []PromptConfig{{ID: "review", App: "claude", Name: "Review", Content: "review carefully"}}, Agents: map[string]string{"claude": "openai/gpt"}, Routing: []RoutingGroup{{ID: "coding", Models: []string{"openai/gpt"}, Routing: "order"}}}
	if err := store.UpsertProfile(first, false); !errors.Is(err, ErrConfirmationRequired) {
		t.Fatalf("must reject unconfirmed add: %v", err)
	}
	if err := store.UpsertProfile(first, true); err != nil {
		t.Fatal(err)
	}
	if err := store.Switch("work", false); !errors.Is(err, ErrConfirmationRequired) {
		t.Fatalf("must reject unconfirmed switch: %v", err)
	}
	if err := store.Switch("work", true); err != nil {
		t.Fatal(err)
	}
	patch := Profile{Providers: []ProviderConfig{{ID: "openai", Name: "Renamed", Endpoint: "https://api.example/v2"}, {ID: "new", Name: "New"}}, Agents: map[string]string{"codex": "new/model"}}
	if err := store.Backfill("work", patch, true); err != nil {
		t.Fatal(err)
	}
	profiles, active, err := store.Config()
	if err != nil {
		t.Fatal(err)
	}
	p := profiles["work"]
	if active != "work" || len(p.Providers) != 2 || p.Providers[0].Endpoint != "https://api.example/v2" || len(p.MCP) != 1 || len(p.Skills) != 1 || len(p.Prompts) != 1 || p.Agents["codex"] != "new/model" {
		t.Fatalf("backfill lost unrelated resources: %#v active=%q", p, active)
	}
	b, err := store.Export()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "secret-value") {
		t.Fatal("export leaked secret material")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		t.Fatalf("configuration permissions are too broad: %o", info.Mode().Perm())
	}
}

func TestCCSwitchOfficialV1DeepLinksAreEncodedAndGuardSecrets(t *testing.T) {
	link, err := BuildCCSwitchLink(DeepLinkInput{Resource: "prompt", App: "claude", Name: "review & test", PromptContent: "line one\nline two"})
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	decoded, err := base64.StdEncoding.DecodeString(q.Get("content"))
	if err != nil || string(decoded) != "line one\nline two" {
		t.Fatalf("prompt not encoded: %q %v", decoded, err)
	}
	if q.Get("name") != "review & test" || u.Scheme != "ccswitch" || u.Host != "v1" || u.Path != "/import" {
		t.Fatalf("not a documented CC Switch V1 deep link: %s", link)
	}
	secret := "only-on-user-approval"
	if _, err := BuildCCSwitchLink(DeepLinkInput{Resource: "provider", App: "claude", Name: "custom", Endpoint: "https://api.example/v1", APIKey: secret}); !errors.Is(err, ErrSecretNotAuthorized) {
		t.Fatalf("secret must require both authorizations: %v", err)
	}
	providerLink, err := BuildCCSwitchLink(DeepLinkInput{Resource: "provider", App: "claude", Name: "custom", Endpoint: "https://api.example/v1", APIKey: secret, IncludeAPIKey: true, Authorized: true})
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := url.Parse(providerLink)
	if parsed.Query().Get("apiKey") != secret {
		t.Fatal("authorized provider key was not encoded into link")
	}
	if _, err := BuildCCSwitchLink(DeepLinkInput{Resource: "mcp", Apps: []string{"claude"}, MCPConfig: json.RawMessage(`{"mcpServers":{"x":{"env":{"API_KEY":"real-secret-value-longer-than-twelve"}}}}`)}); !errors.Is(err, ErrSecretNotAuthorized) {
		t.Fatalf("MCP credentials must require explicit opt-in: %v", err)
	}
	if _, err := BuildCCSwitchLink(DeepLinkInput{Resource: "mcp", Apps: []string{"claude"}, MCPConfig: json.RawMessage("not-json")}); err == nil {
		t.Fatal("invalid MCP JSON accepted")
	}
}

func TestStorePathIsRestrictedToSahayiOwnedProfile(t *testing.T) {
	for _, path := range []string{filepath.Join(t.TempDir(), ".claude", "settings.json"), filepath.Join(t.TempDir(), "cc-switch.db"), filepath.Join(t.TempDir(), "sahayi", "settings.json")} {
		if _, err := OpenStore(path); err == nil {
			t.Fatalf("private or non-owned path must be rejected: %q", filepath.Base(path))
		}
	}
}

func TestStoreRejectsInlineCredentialsButAcceptsSecretReferences(t *testing.T) {
	root := storeTestRoot(t)
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(filepath.Join(root, "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UpsertProfile(Profile{ID: "bad", Name: "Bad", MCP: []MCPConfig{{ID: "server", Apps: []string{"claude"}, Config: json.RawMessage(`{"mcpServers":{"x":{"env":{"API_KEY":"real-secret-value-longer-than-twelve"}}}}`)}}}, true); err == nil {
		t.Fatal("inline credential-like value must be refused")
	}
	if err := store.UpsertProfile(Profile{ID: "safe", Name: "Safe", Providers: []ProviderConfig{{ID: "p", Name: "p", SecretRef: "vault://provider/key"}}}, true); err != nil {
		t.Fatalf("secret reference should be accepted: %v", err)
	}
}

func TestMagpieIntentAndQuotaControlsRequireConsent(t *testing.T) {
	var calls [][]string
	runner := CommandRunner{Binary: "magpie-test", Exec: func(_ context.Context, _ string, args ...string) ([]byte, error) {
		calls = append(calls, append([]string(nil), args...))
		return nil, nil
	}}
	cli := MagpieCLI{Runner: runner}
	if _, err := cli.AddIntentRule(t.Context(), "coding", "quick question", "cheap/model", "router/model", false); !errors.Is(err, ErrConfirmationRequired) {
		t.Fatalf("intent mutation must require consent: %v", err)
	}
	if _, err := cli.SetAccountCap(t.Context(), "provider/account-id", 60, false); !errors.Is(err, ErrConfirmationRequired) {
		t.Fatalf("quota mutation must require consent: %v", err)
	}
	if len(calls) != 0 {
		t.Fatalf("unconfirmed command executed: %#v", calls)
	}
	if _, err := cli.AddIntentRule(t.Context(), "coding", "quick question", "cheap/model", "router/model", true); err != nil {
		t.Fatal(err)
	}
	if _, err := cli.SetAccountCap(t.Context(), "provider/account-id", 60, true); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[0][0] != "group" || calls[0][1] != "rule" || calls[1][1] != "account-cap" {
		t.Fatalf("unexpected official CLI operations: %#v", calls)
	}
}

func TestStableProfileIDs(t *testing.T) {
	got := StableProfileIDs(map[string]Profile{"z": {}, "a": {}, "m": {}})
	if !reflect.DeepEqual(got, []string{"a", "m", "z"}) {
		t.Fatalf("got %v", got)
	}
}
