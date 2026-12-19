package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sahayiai/remote/internal/relay"
)

func TestCenterPublicRoutes(t *testing.T) {
	assets := t.TempDir()
	if err := os.WriteFile(filepath.Join(assets, "index.html"), []byte("<main>Sahayi</main>"), 0600); err != nil {
		t.Fatal(err)
	}
	business := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("business " + r.Method + " " + r.URL.RequestURI()))
	})
	server := (&center{business: business, relay: relay.NewCenter(), origin: "https://sahayi.example.invalid", assets: assets}).routes()
	tests := []struct {
		method, path, contains string
		status                 int
	}{
		{"GET", "/devices", "<main>Sahayi</main>", 200},
		{"GET", "/api/missing", "business GET /api/missing", 202},
		{"PATCH", "/api/admin/channels/1?q=test", "business PATCH /api/admin/channels/1?q=test", 202},
		{"POST", "/v1/chat/completions", "business POST /v1/chat/completions", 202},
		{"GET", "/api/remote/v1/devices", "unauthorized", 401},
		{"POST", "/api/setup", "business POST /api/setup", 202},
		{"POST", "/api/remote/v1/pairings/redeem", "bad_request", 400},
		{"POST", "/internal/remote/v1/5bb1d9d2-bc0e-4b47-9830-b942c3ca859f", "", 405},
	}
	for _, test := range tests {
		t.Run(test.method+" "+test.path, func(t *testing.T) {
			req := httptest.NewRequest(test.method, test.path, nil)
			response := httptest.NewRecorder()
			server.ServeHTTP(response, req)
			if response.Code != test.status || !strings.Contains(response.Body.String(), test.contains) {
				t.Fatalf("status = %d, body = %q", response.Code, response.Body.String())
			}
		})
	}
}

func TestGatewayUsageRequiresCompleteUpstreamResponse(t *testing.T) {
	const frame = `data: {"usage":{"prompt_tokens":12,"completion_tokens":4}}`
	got, err := readGatewayUsage([]byte(frame+"\n\ndata: [DONE]\n\n"), true)
	if err != nil || got.Input != 12 || got.Output != 4 {
		t.Fatalf("unexpected usage: %+v, %v", got, err)
	}
	if _, err := readGatewayUsage([]byte(frame+"\n\n"), true); err == nil {
		t.Fatal("incomplete stream must not be settled")
	}
}

func TestCenterTicketUsesPublicOrigin(t *testing.T) {
	c := &center{relay: relay.NewCenter(), origin: "https://sahayi.example.invalid"}
	response := httptest.NewRecorder()
	const id = "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f"
	c.writeTicket(response, id, "client")
	if response.Code != http.StatusCreated || !strings.Contains(response.Body.String(), `"socket_url":"wss://sahayi.example.invalid/api/remote/v1/socket/`+id+`"`) {
		t.Fatalf("unexpected ticket response status %d", response.Code)
	}
}
