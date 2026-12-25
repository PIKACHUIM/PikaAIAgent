package main

import (
	"context"
	"fmt"
	"time"

	"encoding/json"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestIntegrationRequestUsesExplicitRoutes(t *testing.T) {
	var gotMethod, gotPath, gotAuth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath, gotAuth = r.Method, r.URL.RequestURI(), r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"number":7}]}`))
	}))
	defer server.Close()
	api, err := NewAPIClient(server.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	api.http = server.Client()
	var response struct {
		Data []struct {
			Number int `json:"number"`
		} `json:"data"`
	}
	if err := integrationRequest(context.Background(), api, http.MethodGet, "/api/integrations/github/repos/acme/widget/issues?state=open", nil, &response); err != nil {
		t.Fatal(err)
	}
	if gotMethod != http.MethodGet || gotPath != "/api/integrations/github/repos/acme/widget/issues?state=open" || gotAuth != "Bearer test-token" {
		t.Fatalf("unexpected request %s %s auth=%q", gotMethod, gotPath, gotAuth)
	}
	if len(response.Data) != 1 || response.Data[0].Number != 7 {
		t.Fatalf("unexpected response: %#v", response)
	}
}

func TestIntegrationRequestWritesStayWithinApprovalContract(t *testing.T) {
	var got map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/integrations/approvals" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"approval":{"id":"a1","state":"pending"}}`))
	}))
	defer server.Close()
	api, err := NewAPIClient(server.URL, "test-token")
	if err != nil {
		t.Fatal(err)
	}
	api.http = server.Client()
	input := map[string]any{"provider": "github", "resource": "acme/widget", "action": "github:pulls.create", "target": "acme/widget/pulls", "parameters": map[string]any{"title": "Feature", "body": "Details", "head": "feature", "base": "main"}, "mode": "always_ask"}
	var output map[string]any
	if err := integrationRequest(context.Background(), api, http.MethodPost, "/api/integrations/approvals", input, &output); err != nil {
		t.Fatal(err)
	}
	if got["target"] != "acme/widget/pulls" || got["action"] != "github:pulls.create" {
		t.Fatalf("request contract mismatch: %#v", got)
	}
	params := got["parameters"].(map[string]any)
	if params["title"] != "Feature" || params["head"] != "feature" || params["base"] != "main" {
		t.Fatalf("write params mismatch: %#v", params)
	}
}

func TestProjectsAdminCanReviewButCannotExecuteOwnOrOthersApproval(t *testing.T) {
	var mu sync.Mutex
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requests = append(requests, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/integrations/approvals":
			if r.Method == http.MethodGet {
				status := "pending"
				if len(requests) == 4 {
					status = "approved"
				}
				fmt.Fprintf(w, `{"approvals":[{"id":"approval-approved","actor_user_id":"requester","provider":"github","resource":"acme/widget","action":"github:issues.create","target":"acme/widget/issues","state":"%s"}]}`, status)
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			params := body["parameters"].(map[string]any)
			if body["target"] != "acme/widget/issues" || params["title"] != "Bug report" {
				t.Errorf("request payload %#v", body)
			}
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"approval":{"id":"approval-new","state":"pending"}}`)
		case "/api/integrations/approvals/approval-approved/review":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["decision"] != "approved" {
				t.Errorf("review body %#v", body)
			}
			fmt.Fprint(w, `{"approval":{"state":"approved"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		api, _ := NewAPIClient(server.URL, "admin-token")
		return projectsPage(cx, appState{user: User{ID: "admin", Role: "admin"}}, func(appState) (*APIClient, error) { return api, nil })
	}, nsgotest.Size(390, 2000))
	app.Type("id:integration-repository", "acme/widget")
	app.Type("id:integration-issue-title", "Bug report")
	app.Press("id:integration-create-issue")
	app.WaitFor("id:integration-approved-approval-approved", 2*time.Second)
	app.Press("id:integration-approved-approval-approved")
	app.WaitFor("text:发起人：requester · approved", 2*time.Second)
	if app.Exists("id:integration-execute-approval-approved") || app.Exists("id:integration-approved-approval-approved") {
		t.Fatal("admin may not execute or re-approve another user's approved request")
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(requests, []string{"POST /api/integrations/approvals", "GET /api/integrations/approvals", "POST /api/integrations/approvals/approval-approved/review", "GET /api/integrations/approvals"}) {
		t.Fatalf("requests = %#v", requests)
	}
}

func TestProjectsRequesterCanExecuteOwnApprovedButCannotReview(t *testing.T) {
	var mu sync.Mutex
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requests = append(requests, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/integrations/approvals":
			if len(requests) == 1 {
				fmt.Fprint(w, `{"approvals":[{"id":"mine","actor_user_id":"requester","provider":"cloudflare","resource":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/proj","action":"cloudflare:deployments.retry","target":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/proj/deploy1","state":"approved"}]}`)
				return
			}
			fmt.Fprint(w, `{"approvals":[{"id":"mine","actor_user_id":"requester","provider":"cloudflare","resource":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/proj","action":"cloudflare:deployments.retry","target":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/proj/deploy1","state":"consumed"}]}`)
		case "/api/integrations/approvals/mine/execute":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["mode"] != "always_ask" {
				t.Errorf("execute body %#v", body)
			}
			fmt.Fprint(w, `{"status":200,"data":{"id":"deployed-ok"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		api, _ := NewAPIClient(server.URL, "requester-token")
		return projectsPage(cx, appState{user: User{ID: "requester", Role: "user"}}, func(appState) (*APIClient, error) { return api, nil })
	}, nsgotest.Size(390, 2000))
	app.Press("id:integration-refresh-approvals")
	app.WaitFor("id:integration-execute-mine", 2*time.Second)
	if app.Exists("id:integration-approved-mine") || app.Exists("id:integration-rejected-mine") {
		t.Fatal("requester may not review approval")
	}
	app.Press("id:integration-execute-mine")
	app.WaitFor("text:consumed", 2*time.Second)
	if app.Exists("id:integration-execute-mine") {
		t.Fatal("consumed approval must not be executable")
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(requests, []string{"GET /api/integrations/approvals", "POST /api/integrations/approvals/mine/execute", "GET /api/integrations/approvals"}) {
		t.Fatalf("requests = %#v", requests)
	}
}

func TestIntegrationRequestRejectsUnlistedAndMismatchedRoutes(t *testing.T) {
	api, err := NewAPIClient("http://127.0.0.1", "test-token")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/integrations/arbitrary", "/api/integrations/github/repos/a/b/issues/99", "/api/integrations/approvals/id/other"} {
		if err := integrationRequest(context.Background(), api, http.MethodPost, path, map[string]any{}, nil); err == nil || !strings.Contains(err.Error(), "不支持") {
			t.Errorf("expected rejection for %q, got %v", path, err)
		}
	}
}
