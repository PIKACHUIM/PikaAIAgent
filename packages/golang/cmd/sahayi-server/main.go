package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/golang-jwt/jwt/v5"
	_ "github.com/jackc/pgx/v5/stdlib"
	"sahayiai/remote/internal/relay"
)

const prefix = "/api/remote/v1"
const dateFormat = "2006-01-02T15:04:05.000Z"

var codePattern = regexp.MustCompile(`^[A-Z0-9]{12}$`)
var devicePattern = regexp.MustCompile(`^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
var tokenPattern = regexp.MustCompile(`^sahayi-node-[a-f0-9]{64}$`)

type center struct {
	db         *sql.DB
	signingKey []byte
	relay      interface {
		http.Handler
		Issue(string, string) (relay.IssuedTicket, int)
		Revoke(string)
	}
	origin          string
	business        http.Handler
	assets          string
	setupToken      string
	inflightCharges sync.Map
}

type device struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Platform string  `json:"platform"`
	Presence string  `json:"presence"`
	LastSeen *string `json:"last_seen_at"`
}

func main() {
	key, origin := os.Getenv("JWT_SECRET"), os.Getenv("SAHAYI_PUBLIC_URL")
	base, err := url.Parse(origin)
	if len(key) < 32 || err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || (base.Path != "" && base.Path != "/") {
		log.Fatal("Set JWT_SECRET (32+ characters) and SAHAYI_PUBLIC_URL (HTTPS origin)")
	}
	db, err := sql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	err = db.PingContext(ctx)
	cancel()
	if err != nil {
		log.Fatal(err)
	}
	business, err := newBusinessProxy(os.Getenv("SAHAYI_BUSINESS_PORT"))
	if err != nil {
		log.Fatal(err)
	}
	app := &center{
		business: business,
		db:       db, signingKey: []byte(key), relay: relay.NewCenter(),
		origin: strings.TrimRight(origin, "/"), assets: os.Getenv("SAHAYI_ASSETS_DIR"), setupToken: os.Getenv("SETUP_TOKEN"),
	}
	addr := os.Getenv("SAHAYI_SERVER_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	server := &http.Server{Addr: addr, Handler: app.routes(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 90 * time.Second}
	log.Fatal(server.ListenAndServe())
}

func (c *center) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+prefix+"/pairings", c.account(c.pair))
	mux.HandleFunc("POST "+prefix+"/pairings/redeem", c.redeem)
	mux.HandleFunc("GET "+prefix+"/devices", c.account(c.list))
	mux.HandleFunc("DELETE "+prefix+"/devices/{id}", c.account(c.revoke))
	mux.HandleFunc("POST "+prefix+"/devices/{id}/connection-tickets", c.ticket)
	mux.Handle("GET "+prefix+"/socket/{device}", c.relay)
	mux.HandleFunc("GET "+prefix+"/capabilities", capabilities)
	if c.business == nil {
		c.registerStandalone(mux)
	} else {
		for _, method := range []string{"GET", "POST", "PUT"} {
			mux.Handle(method+" "+workspaceConfigPath, c.business)
		}
	}
	mux.HandleFunc("GET /", c.serveAssets)
	allowedOrigins := strings.Split(os.Getenv("CORS_ORIGINS"), ",")
	if len(allowedOrigins) == 1 && strings.TrimSpace(allowedOrigins[0]) == "" {
		allowedOrigins = []string{"http://localhost:5173", "http://localhost:4173", "http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "capacitor://localhost", "ionic://localhost", "http://localhost"}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		localRemoteRoute := (path == prefix || strings.HasPrefix(path, prefix+"/")) && path != prefix+"/recent-session"
		if c.business != nil && !localRemoteRoute && (strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/v1/")) {
			c.business.ServeHTTP(w, r)
			return
		}
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Add("Vary", "Origin")
			for _, allowed := range allowedOrigins {
				if candidate := strings.TrimSpace(allowed); candidate == origin || candidate == "*" {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					if r.Method == http.MethodOptions {
						w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
						w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key, X-Setup-Token, Idempotency-Key")
						w.Header().Set("Access-Control-Max-Age", "86400")
						w.WriteHeader(http.StatusNoContent)
						return
					}
					break
				}
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func capabilities(w http.ResponseWriter, _ *http.Request) {
	respond(w, 200, map[string]any{
		"server":   "go",
		"protocol": "manager-client.v1",
		"server_capabilities": map[string]string{
			"manager_relay":  "supported",
			"local_process":  "unsupported",
			"hosted_models":  "supported",
			"oidc":           "unsupported",
			"budget_preview": "unsupported",
		},
		// Manager payload protection is negotiated by the two endpoints, not the relay.
		"privacy_modes": []string{"e2ee", "trusted_relay"},
		"managers":      []string{"sahayi", "kettu", "ovis", "orca"},
	})
}

func (c *center) registerStandalone(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", c.health)
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, 200, map[string]string{"app_name": "Sahayi", "storage_driver": "postgres"})
	})
	mux.HandleFunc("GET /api/setup/status", c.setupStatus)
	mux.HandleFunc("POST /api/setup", c.setup)
	mux.HandleFunc("POST /api/auth/signin", c.signin)
	mux.HandleFunc("POST /api/auth/refresh", c.refresh)
	mux.HandleFunc("POST /api/auth/signout", c.signout)
	mux.HandleFunc("GET /api/user/me", c.account(c.me))
	mux.HandleFunc("GET /api/user/models", c.account(c.models))
	mux.HandleFunc("GET /api/user/usage", c.account(c.usage))
	mux.HandleFunc("GET /api/user/ledger", c.account(c.ledger))
	mux.HandleFunc("GET /api/user/api-keys", c.account(c.listAPIKeys))
	mux.HandleFunc("POST /api/user/api-keys", c.account(c.createAPIKey))
	mux.HandleFunc("DELETE /api/user/api-keys/{id}", c.account(c.deleteAPIKey))
	mux.HandleFunc("GET /v1/models", c.gatewayIdentity(c.gatewayModels))
	mux.HandleFunc("POST /v1/chat/completions", c.gatewayIdentity(c.gatewayChat))
	c.registerConfiguration(mux)
	c.registerRemoteConfiguration(mux)
}

func respond(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if payload != nil {
		_ = json.NewEncoder(w).Encode(payload)
	}
}

func fail(w http.ResponseWriter, status int, code, message string) {
	respond(w, status, map[string]any{"error": map[string]any{"code": code, "message": message, "details": nil}})
}

func databaseFailure(w http.ResponseWriter, err error) {
	log.Printf("database operation failed: %T", err)
	fail(w, 500, "internal_error", "服务器内部错误")
}

func bearer(r *http.Request) string {
	value, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	return strings.TrimSpace(value)
}

func (c *center) account(next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		value := bearer(r)
		if strings.HasPrefix(value, "sk-sahayi-") || r.Header.Get("X-API-Key") != "" {
			fail(w, 403, "forbidden", "请使用账号会话管理设备")
			return
		}
		claims := jwt.MapClaims{}
		_, err := jwt.ParseWithClaims(value, claims, func(*jwt.Token) (any, error) { return c.signingKey, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("sahayi"), jwt.WithExpirationRequired())
		user, _ := claims.GetSubject()
		if err != nil || user == "" || claims["typ"] != "access" {
			fail(w, 401, "unauthorized", "未登录或凭证已失效")
			return
		}
		var status string
		err = c.db.QueryRowContext(r.Context(), "SELECT status FROM users WHERE id = $1", user).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 401, "unauthorized", "账号不存在")
			return
		}
		if err != nil {
			databaseFailure(w, err)
			return
		}
		if status != "active" {
			fail(w, 403, "forbidden", "账号已被停用或封禁")
			return
		}
		next(w, r, user)
	}
}

func randomHex(size int) string {
	b := make([]byte, size)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
func digest(value string) string { b := sha256.Sum256([]byte(value)); return hex.EncodeToString(b[:]) }
func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&15 | 64
	b[8] = b[8]&63 | 128
	s := hex.EncodeToString(b[:])
	return s[:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:]
}

func (c *center) pair(w http.ResponseWriter, r *http.Request, user string) {
	var value [12]byte
	_, _ = rand.Read(value[:])
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	for i, b := range value {
		value[i] = chars[b&31]
	}
	now := time.Now().UTC()
	expiry := now.Add(5 * time.Minute).Format(dateFormat)
	var id string
	err := c.db.QueryRowContext(r.Context(), `INSERT INTO remote_pairings (user_id,code_hash,expires_at) VALUES($1,$2,$3)
 ON CONFLICT (user_id) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at
 WHERE remote_pairings.expires_at <= $4 OR EXISTS (SELECT 1 FROM remote_devices WHERE pairing_hash=remote_pairings.code_hash)
 RETURNING user_id`, user, digest(string(value[:])), expiry, now.Format(dateFormat)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 429, "too_many_requests", "请在现有配对码过期后重试")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 201, map[string]string{"code": string(value[:]), "expires_at": expiry})
}

func (c *center) redeem(w http.ResponseWriter, r *http.Request) {
	var payload struct {
		Code     string
		Name     string
		Platform string
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&payload)
	var size *http.MaxBytesError
	if errors.As(err, &size) {
		fail(w, 413, "payload_too_large", "请求过大")
		return
	}
	name := strings.TrimSpace(payload.Name)
	if err != nil || !codePattern.MatchString(payload.Code) || name == "" || len(utf16.Encode([]rune(name))) > 80 {
		fail(w, 400, "bad_request", "配对请求格式无效")
		return
	}
	switch payload.Platform {
	case "windows", "macos", "linux", "android", "ios":
	default:
		fail(w, 400, "bad_request", "配对请求格式无效")
		return
	}
	out := device{ID: uuid(), Name: name, Platform: payload.Platform, Presence: "unknown"}
	token := "sahayi-node-" + randomHex(32)
	now := time.Now().UTC().Format(dateFormat)
	err = c.db.QueryRowContext(r.Context(), `INSERT INTO remote_devices (id,user_id,name,platform,pairing_hash,token_hash,created_at)
 SELECT $1,p.user_id,$2,$3,p.code_hash,$4,$5 FROM remote_pairings p JOIN users u ON u.id=p.user_id
 WHERE p.code_hash=$6 AND p.expires_at>$5 AND u.status='active'
 ON CONFLICT (pairing_hash) DO NOTHING RETURNING id`, out.ID, name, out.Platform, digest(token), now, digest(payload.Code)).Scan(&out.ID)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "配对码无效、已使用或已过期")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 201, map[string]any{"device": out, "node_token": token})
}

func (c *center) list(w http.ResponseWriter, r *http.Request, user string) {
	rows, err := c.db.QueryContext(r.Context(), `SELECT id,name,platform,last_seen_at FROM remote_devices WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC,id ASC`, user)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	devices := []device{}
	for rows.Next() {
		d := device{Presence: "unknown"}
		if err := rows.Scan(&d.ID, &d.Name, &d.Platform, &d.LastSeen); err != nil {
			databaseFailure(w, err)
			return
		}
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"devices": devices})
}

func (c *center) revoke(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if !devicePattern.MatchString(id) {
		fail(w, 400, "bad_request", "设备 ID 格式无效")
		return
	}
	var matched string
	err := c.db.QueryRowContext(r.Context(), `UPDATE remote_devices SET revoked_at=COALESCE(revoked_at,$1) WHERE id=$2 AND user_id=$3 RETURNING id`, time.Now().UTC().Format(dateFormat), id, user).Scan(&matched)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "设备不存在")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	c.relay.Revoke(id)
	respond(w, 204, nil)
}

func (c *center) ticket(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	value := bearer(r)
	if tokenPattern.MatchString(value) {
		var matched string
		err := c.db.QueryRowContext(r.Context(), `SELECT d.id FROM remote_devices d JOIN users u ON u.id=d.user_id WHERE d.id=$1 AND d.token_hash=$2 AND d.revoked_at IS NULL AND u.status='active'`, id, digest(value)).Scan(&matched)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 401, "unauthorized", "设备凭证无效")
			return
		}
		if err != nil {
			databaseFailure(w, err)
			return
		}
		now := time.Now().UTC()
		_, err = c.db.ExecContext(r.Context(), `UPDATE remote_devices SET last_seen_at=$1 WHERE id=$2 AND revoked_at IS NULL AND (last_seen_at IS NULL OR last_seen_at < $3)`, now.Format(dateFormat), id, now.Add(-5*time.Minute).Format(dateFormat))
		if err != nil {
			databaseFailure(w, err)
			return
		}
		c.writeTicket(w, id, "node")
		return
	}
	c.account(func(w http.ResponseWriter, r *http.Request, user string) {
		var matched string
		err := c.db.QueryRowContext(r.Context(), `SELECT id FROM remote_devices WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL`, id, user).Scan(&matched)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "not_found", "设备不存在")
			return
		}
		if err != nil {
			databaseFailure(w, err)
			return
		}
		c.writeTicket(w, id, "client")
	})(w, r)
}

func (c *center) writeTicket(w http.ResponseWriter, id, role string) {
	ticket, status := c.relay.Issue(id, role)
	if status == http.StatusTooManyRequests {
		fail(w, 429, "too_many_requests", "连接过于频繁")
		return
	}
	if status != http.StatusCreated {
		fail(w, 503, "relay_unavailable", "连接服务暂不可用")
		return
	}
	ticket.SocketURL = "wss://" + strings.TrimPrefix(c.origin, "https://") + prefix + "/socket/" + id
	respond(w, http.StatusCreated, ticket)
}
