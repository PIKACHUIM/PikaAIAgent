package main

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
	"sahayiai/remote/internal/relay"
)

func TestStandaloneIsDefault(t *testing.T) {
	business, err := newBusinessProxy("")
	if err != nil || business != nil {
		t.Fatal("an unset SAHAYI_BUSINESS_PORT must not forward API requests")
	}
	for _, port := range []string{"0", "65536", "https://example.invalid", "8788/path"} {
		if _, err := newBusinessProxy(port); err == nil {
			t.Errorf("unexpected business proxy for %q", port)
		}
	}
	if proxy, err := newBusinessProxy("8788"); err != nil || proxy == nil {
		t.Fatal("explicit local business port unavailable")
	}
}

func TestCenterCapabilities(t *testing.T) {
	legacy := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("capability request escaped the center") })
	for _, business := range []http.Handler{nil, legacy} {
		server := (&center{business: business, relay: relay.NewCenter()}).routes()
		out := httptest.NewRecorder()
		server.ServeHTTP(out, httptest.NewRequest("GET", prefix+"/capabilities", nil))
		var info struct {
			Server       string            `json:"server"`
			Protocol     string            `json:"protocol"`
			Capabilities map[string]string `json:"server_capabilities"`
			Managers     []string          `json:"managers"`
			PrivacyModes []string          `json:"privacy_modes"`
		}
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &info) != nil || info.Server != "go" || info.Protocol != "manager-client.v1" || !slices.Equal(info.Managers, []string{"sahayi", "kettu", "ovis", "orca"}) || !slices.Equal(info.PrivacyModes, []string{"e2ee", "trusted_relay"}) {
			t.Fatalf("unexpected discovery response: %d %s", out.Code, out.Body)
		}
		for name, state := range map[string]string{"manager_relay": "supported", "local_process": "unsupported", "hosted_models": "supported", "oidc": "unsupported", "budget_preview": "unsupported"} {
			if info.Capabilities[name] != state {
				t.Errorf("%s: got %q, want %q", name, info.Capabilities[name], state)
			}
		}
	}
}

func TestStandaloneRoutes(t *testing.T) {
	t.Setenv("CORS_ORIGINS", "https://client.example.invalid")
	server := (&center{relay: relay.NewCenter(), origin: "https://sahayi.example.invalid"}).routes()
	for _, tc := range []struct {
		method, path, contains string
		status                 int
	}{
		{"GET", "/api/config", `"storage_driver":"postgres"`, 200},
		{"GET", "/api/health", `"db":"error"`, 503},
		{"GET", "/api/missing", "not_found", 404},
		{"POST", "/api/setup", "forbidden", 403},
		{"POST", "/api/auth/signin", "bad_request", 400},
		{"POST", "/api/auth/refresh", "bad_request", 400},
		{"POST", "/api/auth/signout", `"ok":true`, 200},
		{"GET", "/api/user/me", "unauthorized", 401},
		{"GET", "/api/user/usage", "unauthorized", 401},
		{"GET", "/api/user/ledger", "unauthorized", 401},
		{"GET", "/api/user/models", "unauthorized", 401},
		{"GET", "/api/user/api-keys", "unauthorized", 401},
		{"POST", "/api/user/api-keys", "unauthorized", 401},
		{"DELETE", "/api/user/api-keys/key", "unauthorized", 401},
		{"GET", "/api/skills", "unauthorized", 401},
		{"PATCH", "/api/skills/rules/r", "unauthorized", 401},
		{"POST", "/api/skills/mcp", "unauthorized", 401},
		{"GET", "/api/agents/teams", "unauthorized", 401},
		{"GET", "/v1/models", "unauthorized", 401},
		{"POST", "/v1/chat/completions", "unauthorized", 401},
		{"POST", prefix + "/pairings", "unauthorized", 401},
		{"POST", prefix + "/devices/d/connection-tickets", "unauthorized", 401},
		{"GET", prefix + "/devices", "unauthorized", 401},
		{"GET", prefix + "/recent-session", "unauthorized", 401},
		{"PUT", prefix + "/recent-session", "unauthorized", 401},
		{"GET", prefix + "/devices/d/workspaces/w/config/current", "unauthorized", 401},
		{"GET", prefix + "/devices/d/workspaces/w/config/catalog", "unauthorized", 401},
		{"GET", prefix + "/devices/d/workspaces/w/config/versions", "unauthorized", 401},
		{"POST", prefix + "/devices/d/workspaces/w/config/versions", "unauthorized", 401},
		{"PUT", prefix + "/devices/d/workspaces/w/config/active/v", "unauthorized", 401},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`))
			req.Header.Set("Origin", "https://unrelated.example.invalid")
			out := httptest.NewRecorder()
			server.ServeHTTP(out, req)
			if out.Code != tc.status || !strings.Contains(out.Body.String(), tc.contains) || out.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatalf("status=%d headers=%v body=%s", out.Code, out.Header(), out.Body)
			}
		})
	}
	req := httptest.NewRequest("OPTIONS", "/v1/chat/completions", nil)
	req.Header.Set("Origin", "https://client.example.invalid")
	out := httptest.NewRecorder()
	server.ServeHTTP(out, req)
	if out.Code != 204 || out.Header().Get("Access-Control-Allow-Origin") != req.Header.Get("Origin") || !strings.Contains(out.Header().Get("Access-Control-Allow-Headers"), "Idempotency-Key") {
		t.Fatalf("gateway preflight failed: %d %v", out.Code, out.Header())
	}
}

// The fixture supplies database/sql rows only. It never opens a PostgreSQL
// connection, and the model transport below never opens a network socket.
type standaloneFixture struct {
	hash, device, nodeHash, pairHash, channel, lastQuery string
	settled, committed                                   bool
}

func (f *standaloneFixture) Connect(context.Context) (driver.Conn, error) { return f, nil }
func (f *standaloneFixture) Driver() driver.Driver                        { return nil }
func (f *standaloneFixture) Close() error                                 { return nil }
func (f *standaloneFixture) Begin() (driver.Tx, error)                    { return f, nil }
func (f *standaloneFixture) Commit() error                                { f.committed = true; return nil }
func (f *standaloneFixture) Rollback() error                              { return nil }
func (f *standaloneFixture) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("unexpected prepare")
}

func (f *standaloneFixture) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	switch {
	case strings.HasPrefix(query, "INSERT INTO refresh_tokens") && args[1].Value == "owner":
		return driver.RowsAffected(1), nil
	case strings.HasPrefix(query, "INSERT INTO workspace_config_versions"):
		return driver.RowsAffected(1), nil
	case strings.HasPrefix(query, "UPDATE remote_devices SET last_seen_at=") && args[1].Value == f.device:
		return driver.RowsAffected(1), nil
	}
	return nil, errors.New("unexpected write")
}

type fixtureRow []driver.Value

func (r *fixtureRow) Columns() []string {
	columns := make([]string, len(*r))
	for i := range columns {
		columns[i] = fmt.Sprintf("col_%d", i)
	}
	return columns
}
func (r *fixtureRow) Close() error { return nil }
func (r *fixtureRow) Next(dst []driver.Value) error {
	if *r == nil {
		return io.EOF
	}
	copy(dst, *r)
	*r = nil
	return nil
}

func (f *standaloneFixture) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	f.lastQuery = query
	if strings.Contains(query, "remote_recent_sessions") {
		if strings.HasPrefix(query, "INSERT") {
			return &fixtureRow{"owner"}, nil
		}
		return &fixtureRow{f.device, "workspace", "runtime", "session"}, nil
	}
	user := fixtureRow{"owner", "test@example.invalid", "Test", "", "admin", "active", nil, int64(0), true, "2026-01-01T00:00:00.000Z"}
	switch {
	case strings.Contains(query, "EXISTS(SELECT 1 FROM users)"):
		return &fixtureRow{true}, nil
	case strings.Contains(query, "password FROM users") && args[0].Value == user[1]:
		user = append(user, f.hash)
		return &user, nil
	case strings.HasPrefix(query, "SELECT status FROM users") && args[0].Value == "owner":
		return &fixtureRow{"active"}, nil
	case strings.Contains(query, "json_agg(s ORDER BY") && strings.HasPrefix(query, "SELECT id,email,") && args[0].Value == "owner":
		user = append(user, float64(1), []byte(`[]`))
		return &user, nil
	case strings.Contains(query, "FROM remote_devices WHERE user_id=") && args[0].Value == "owner":
		return &fixtureRow{f.device, "Test node", "linux", nil}, nil
	case strings.HasPrefix(query, "INSERT INTO remote_pairings") && args[0].Value == "owner":
		f.pairHash = args[1].Value.(string)
		return &fixtureRow{"owner"}, nil
	case strings.HasPrefix(query, "DELETE FROM refresh_tokens"):
		return &fixtureRow{"owner"}, nil
	case strings.HasPrefix(query, "INSERT INTO workspace_config_heads"):
		return &fixtureRow{args[2].Value}, nil
	case strings.HasPrefix(query, "INSERT INTO remote_recent_sessions"):
		return &fixtureRow{"owner"}, nil
	case strings.HasPrefix(query, "SELECT s.device_id,s.workspace_id"):
		return &fixtureRow{f.device, "workspace", "runtime", "session"}, nil
	case strings.HasPrefix(query, "SELECT id,email,") && strings.Contains(query, "status='active'"):
		return &fixtureRow{"owner", "test@example.invalid", "Test", "", "admin", "active", nil, int64(0), true, "2026-01-01T00:00:00.000Z"}, nil
	case strings.HasPrefix(query, "INSERT INTO remote_devices"):
		if args[5].Value != f.pairHash || args[4].Value == f.pairHash {
			return nil, errors.New("pairing code was not verified or token is not hashed")
		}
		f.device, f.nodeHash = args[0].Value.(string), args[3].Value.(string)
		return &fixtureRow{f.device}, nil
	case strings.HasPrefix(query, "SELECT d.id FROM remote_devices d"):
		if args[0].Value != f.device || args[1].Value != f.nodeHash {
			return nil, errors.New("invalid node credentials")
		}
		return &fixtureRow{f.device}, nil
	case strings.HasPrefix(query, "SELECT id FROM remote_devices") && args[0].Value == f.device && args[1].Value == "owner":
		return &fixtureRow{f.device}, nil
	case strings.HasPrefix(query, "SELECT EXISTS(SELECT 1 FROM remote_devices"):
		return &fixtureRow{args[0].Value == f.device && args[1].Value == "owner"}, nil
	case strings.Contains(query, "LEFT JOIN workspace_config_heads h") && strings.Contains(query, "token_hash"):
		if args[0].Value != f.device || args[1].Value != f.nodeHash {
			return nil, errors.New("invalid node token")
		}
		return &fixtureRow{[]byte(`null`)}, nil
	case strings.Contains(query, "json_build_object('id',v.id,'created_at',v.created_at,'active'") || strings.Contains(query, "json_agg(json_build_object"):
		if args[0].Value != f.device || args[1].Value != "workspace" {
			return nil, errors.New("invalid workspace scope")
		}
		return &fixtureRow{[]byte(`[]`)}, nil
	case strings.HasPrefix(query, "WITH visible AS ("):
		if strings.Contains(query, "FROM json_array_elements") {
			return &fixtureRow{"mcp", "resource-id", "Test MCP", nil, nil}, nil
		}
		return &fixtureRow{[]byte(`[]`)}, nil
	case strings.Contains(query, "g.available_models FROM users") && args[0].Value == "owner":
		return &fixtureRow{float64(1), `["test-model"]`}, nil
	case strings.HasPrefix(query, "SELECT id,name,display_name"):
		return &fixtureRow{"model-id", "test-model", "Test", `{"chat":true}`, int64(1), int64(2), nil}, nil
	case strings.Contains(query, "FROM models m JOIN channels") && args[0].Value == "test-model" && args[1].Value == "owner":
		return &fixtureRow{"test-model", "test-channel", f.channel, "plain:test-only", int64(1), int64(2), float64(1), nil, true}, nil
	case strings.HasPrefix(query, "SELECT id,email,") && strings.Contains(query, "FROM users WHERE id=") && strings.Contains(query, "DELETE FROM refresh_tokens"):
		return &fixtureRow{"owner", "admin", int64(0), []byte(`[]`)}, nil
	case strings.HasPrefix(query, "SELECT role,balance_micros") && args[0].Value == "owner":
		return &fixtureRow{"admin", int64(0)}, nil
	case strings.HasPrefix(query, "INSERT INTO usage_logs") && args[1].Value == "owner" && args[5].Value == int64(10) && args[6].Value == int64(5):
		f.settled = true
		return &fixtureRow{args[0].Value}, nil
	}
	return nil, errors.New("unexpected query: " + query)
}

func (f *standaloneFixture) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	if r.URL.String() != "https://model.example.invalid/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer test-only" || r.Header.Get("Cookie") != "" || r.Header.Get("X-Setup-Token") != "" {
		return nil, errors.New("unexpected gateway target or credentials")
	}
	if r.Method == http.MethodPost {
		const reply = `{"choices":[{"message":{"role":"assistant","content":"hello"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(reply))}, nil
	}
	return nil, errors.New("unexpected upstream method")
}

func TestStandaloneClientFlow(t *testing.T) {
	t.Setenv("ENCRYPTION_KEY", "")
	hash, err := bcrypt.GenerateFromPassword([]byte("fixture-only"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	fixture := &standaloneFixture{hash: string(hash), device: uuid(), channel: "https://model.example.invalid/v1"}
	db := sql.OpenDB(fixture)
	defer db.Close()
	original := gatewayHTTP
	gatewayHTTP = &http.Client{Transport: fixture}
	t.Cleanup(func() { gatewayHTTP = original })
	app := &center{db: db, signingKey: []byte(randomHex(32)), relay: relay.NewCenter(), origin: "https://sahayi.example.invalid"}
	server := app.routes()
	var auth struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	request := func(method, path, body string, status int, want string) []byte {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if auth.Access != "" {
			r.Header.Set("Authorization", "Bearer "+auth.Access)
		}
		r.Header.Set("Cookie", "test=private")
		if method == "POST" && strings.HasSuffix(path, "/connection-tickets") {
			r.Header.Set("Authorization", "Bearer "+auth.Access)
		}
		r.Header.Set("X-Setup-Token", "never-forward")
		out := httptest.NewRecorder()
		server.ServeHTTP(out, r)
		if out.Code != status || !strings.Contains(out.Body.String(), want) || strings.Contains(out.Body.String(), fixture.hash) {
			t.Fatalf("%s %s: status=%d, wanted %d containing %q and no password hash; database query: %q", method, path, out.Code, status, want, fixture.lastQuery)
		}
		return out.Body.Bytes()
	}
	request("GET", "/api/health", "", 200, `"ok":true`)
	request("GET", "/api/setup/status", "", 200, `"initialized":true`)
	request("POST", "/api/auth/signin", `{"email":"test@example.invalid","password":"wrong"}`, 401, "unauthorized")
	session := request("POST", "/api/auth/signin", `{"email":"TEST@example.invalid","password":"fixture-only"}`, 200, `"token_type":"Bearer"`)
	if json.Unmarshal(session, &auth) != nil || auth.Access == "" || auth.Refresh == "" {
		t.Fatal("missing account session")
	}
	pairing := request("POST", prefix+"/pairings", "{}", 201, `"expires_at"`)
	var pairingResponse struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(pairing, &pairingResponse) != nil || len(pairingResponse.Code) != 12 {
		t.Fatal("missing pairing code")
	}
	accountToken := auth.Access
	auth.Access = ""
	redeemed := request("POST", prefix+"/pairings/redeem", `{"code":"`+pairingResponse.Code+`","name":"Test node","platform":"linux"}`, 201, `"node_token":"sahayi-node-`)
	var redeemedResponse struct {
		Device struct {
			ID string `json:"id"`
		} `json:"device"`
		Token string `json:"node_token"`
	}
	if json.Unmarshal(redeemed, &redeemedResponse) != nil || redeemedResponse.Device.ID != fixture.device || redeemedResponse.Token == "" || fixture.nodeHash != digest(redeemedResponse.Token) {
		t.Fatal("node pairing did not issue a hashed device token")
	}
	nodeRequest := httptest.NewRequest("GET", prefix+"/devices/"+fixture.device+"/workspaces/workspace/config/current", nil)
	nodeRequest.Header.Set("Authorization", "Bearer "+redeemedResponse.Token)
	nodeResponse := httptest.NewRecorder()
	server.ServeHTTP(nodeResponse, nodeRequest)
	if nodeResponse.Code != 200 || !strings.Contains(nodeResponse.Body.String(), `"version":null`) {
		t.Fatalf("node config request failed: %d %s", nodeResponse.Code, nodeResponse.Body)
	}
	nodeTicketRequest := httptest.NewRequest("POST", prefix+"/devices/"+fixture.device+"/connection-tickets", nil)
	nodeTicketRequest.Header.Set("Authorization", "Bearer "+redeemedResponse.Token)
	nodeTicketResponse := httptest.NewRecorder()
	server.ServeHTTP(nodeTicketResponse, nodeTicketRequest)
	if nodeTicketResponse.Code != 201 || !strings.Contains(nodeTicketResponse.Body.String(), `"socket_url":"wss://sahayi.example.invalid`) {
		t.Fatalf("node ticket request failed: %d %s", nodeTicketResponse.Code, nodeTicketResponse.Body)
	}
	auth.Access = accountToken
	request("GET", "/api/user/me", "", 200, `"subscriptions":[]`)
	request("GET", "/api/user/models", "", 200, `"name":"test-model"`)
	request("GET", prefix+"/devices", "", 200, fixture.device)
	devicePath := prefix + "/devices/" + fixture.device
	request("POST", devicePath+"/connection-tickets", "", 201, "wss://sahayi.example.invalid"+prefix+"/socket/"+fixture.device)
	if _, status := app.relay.Issue(fixture.device, "client"); status != http.StatusCreated {
		t.Fatal("account ticket did not mint a matching relay ticket")
	}
	request("GET", devicePath+"/workspaces/w/config/current", "", 401, "unauthorized")
	request("GET", devicePath+"/workspaces/workspace/config/catalog", "", 200, `"resources":[]`)
	request("GET", devicePath+"/workspaces/workspace/config/versions", "", 200, `"versions":[]`)
	version := request("POST", devicePath+"/workspaces/workspace/config/versions", `{"resources":[{"kind":"mcp","id":"resource-id"}]}`, 201, `"id":"`)
	var versionResult struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(version, &versionResult) != nil || versionResult.ID == "" {
		t.Fatal("configuration version has no id")
	}
	request("PUT", devicePath+"/workspaces/workspace/config/active/"+versionResult.ID, "", 200, `"version_id":"`+versionResult.ID+`"`)
	request("PUT", prefix+"/recent-session", `{"device_id":"`+fixture.device+`","runtime_id":"r","session_id":"s","workspace_id":"w"}`, 204, "")
	request("GET", prefix+"/recent-session", "", 200, `"session_id":"session"`)
	request("GET", prefix+"/devices/another/workspaces/w/config/catalog", "", 404, "not_found")
	request("POST", devicePath+"/workspaces/w/config/versions", `{"resources":[{"kind":"mcp","id":"r","url":"invalid"}]}`, 400, "bad_request")
	request("PUT", prefix+"/recent-session", `{"device_id":"`+fixture.device+`","runtime_id":"r","session_id":"s","workspace_id":"w","content":"invalid"}`, 400, "bad_request")
	request("POST", "/api/auth/refresh", `{"refresh_token":"`+auth.Refresh+`"}`, 200, `"token_type":"Bearer"`)
	const chat = `{"model":"test-model","messages":[{"role":"user","content":"hi"}],"stream":false}`
	request("POST", "/v1/chat/completions", chat, 200, `"content":"hello"`)
	if !fixture.settled || !fixture.committed {
		t.Fatal("model usage was not settled")
	}
	for _, channel := range []string{app.origin + "/v1", "https://SAHAYI.example.invalid:443/v1", "http://model.example.invalid/v1", "https://localhost/v1", "https://127.0.0.1/v1", "https://10.0.0.1/v1"} {
		fixture.channel = channel
		request("POST", "/v1/chat/completions", chat, 503, "no_channel")
	}
}
