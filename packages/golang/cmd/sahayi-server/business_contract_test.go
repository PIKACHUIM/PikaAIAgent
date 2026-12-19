package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"sahayiai/remote/internal/relay"
)

// Set SAHAYI_TEST_BUSINESS_PORT to a running scripts/selfhost.mjs process.
// This contract exercises the public Go handler and the real Hono adapter without a DB.
func TestLocalBusinessContract(t *testing.T) {
	port := os.Getenv("SAHAYI_TEST_BUSINESS_PORT")
	if port == "" {
		t.Skip("set SAHAYI_TEST_BUSINESS_PORT to run the live Hono contract")
	}
	proxy, err := newBusinessProxy(port)
	if err != nil {
		t.Fatal(err)
	}
	public := httptest.NewServer((&center{business: proxy, relay: relay.NewCenter()}).routes())
	defer public.Close()
	for _, tc := range []struct {
		method, path, body string
		status             int
	}{
		{"GET", "/api/config", "", 200},
		{"POST", "/api/auth/send-code", `{}`, 400},
		{"GET", "/api/notes", "", 401},
		{"GET", prefix + "/recent-session", "", 401},
		{"PUT", prefix + "/recent-session", `{}`, 401},
		{"GET", prefix + "/devices/d/workspaces/w/config/current", "", 401},
		{"GET", prefix + "/devices/d/workspaces/w/config/catalog", "", 401},
		{"POST", prefix + "/devices/d/workspaces/w/config/versions", `{"resources":[]}`, 401},
		{"PUT", prefix + "/devices/d/workspaces/w/config/active/v", "", 401},
		{"POST", "/v1/chat/completions", `{}`, 401},
		{"OPTIONS", "/api/user/models", "", 204},
		{"GET", "/api/unknown", "", 404},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			var expected string
			for i, base := range []string{"http://127.0.0.1:" + port, public.URL} {
				req, err := http.NewRequest(tc.method, base+tc.path, strings.NewReader(tc.body))
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Origin", "http://localhost:5173")
				req.Header.Set("Content-Type", "application/json")
				res, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				body, err := io.ReadAll(res.Body)
				res.Body.Close()
				if err != nil || res.StatusCode != tc.status {
					t.Fatalf("status=%d err=%v", res.StatusCode, err)
				}
				result := res.Header.Get("Content-Type") + "\n" + res.Header.Get("Access-Control-Allow-Origin") + "\n" + string(body)
				if i == 0 {
					expected = result
				} else if expected != result {
					t.Fatalf("proxy changed response: %q vs %q", expected, result)
				}
			}
		})
	}
}
