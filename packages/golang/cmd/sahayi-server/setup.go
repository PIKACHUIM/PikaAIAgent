package main

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

var emailPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

func (c *center) setupStatus(w http.ResponseWriter, r *http.Request) {
	var initialized bool
	if err := c.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM users)`).Scan(&initialized); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"initialized": initialized, "app_name": "Sahayi", "setup_token_required": true})
}

func (c *center) setup(w http.ResponseWriter, r *http.Request) {
	if len(c.setupToken) < 16 || subtle.ConstantTimeCompare([]byte(c.setupToken), []byte(r.Header.Get("X-Setup-Token"))) != 1 {
		fail(w, 403, "forbidden", "初始化需要配置并提供初始化令牌")
		return
	}
	var body struct{ Email, Username, Password string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil {
		fail(w, 400, "bad_request", "初始化请求格式无效")
		return
	}
	body.Email = strings.ToLower(strings.TrimSpace(body.Email))
	body.Username = strings.TrimSpace(body.Username)
	body.Password = strings.TrimSpace(body.Password)
	if !emailPattern.MatchString(body.Email) || len([]rune(body.Username)) < 2 || len([]rune(body.Username)) > 32 || len([]rune(body.Password)) < 8 || len(body.Password) > 72 {
		fail(w, 400, "bad_request", "请输入有效的邮箱、用户名和密码")
		return
	}
	hashed, err := bcrypt.GenerateFromPassword([]byte(body.Password), 10)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	tx, err := c.db.BeginTx(r.Context(), nil)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(r.Context(), `LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		databaseFailure(w, err)
		return
	}
	var initialized bool
	if err = tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM users)`).Scan(&initialized); err != nil {
		databaseFailure(w, err)
		return
	}
	if initialized {
		fail(w, 409, "conflict", "系统已完成初始化，请直接登录")
		return
	}
	now := time.Now().UTC().Format(dateFormat)
	user := publicUser{ID: uuid(), Email: body.Email, Username: body.Username, Role: "admin", Status: "active", Verified: true, CreatedAt: now}
	if _, err = tx.ExecContext(r.Context(), `INSERT INTO users(id,email,username,password,email_verified_at,role,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,'admin',$5,$5)`, user.ID, user.Email, user.Username, string(hashed), now); err != nil {
		databaseFailure(w, err)
		return
	}
	pair, err := c.tokens(r, tx, user)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 201, pair)
}

func (c *center) health(w http.ResponseWriter, r *http.Request) {
	ok := c.db != nil && c.db.PingContext(r.Context()) == nil
	status, db := 200, "ok"
	if !ok {
		status, db = 503, "error"
	}
	respond(w, status, map[string]any{"ok": ok, "app": "Sahayi", "storage": "postgres", "db": db, "time": time.Now().UTC().Format(dateFormat)})
}

func (c *center) serveAssets(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/v1/") || c.assets == "" {
		fail(w, 404, "not_found", "资源不存在")
		return
	}
	relative := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if relative != "" && filepath.IsLocal(relative) && !strings.Contains(relative, "\\") {
		file := filepath.Join(c.assets, filepath.FromSlash(relative))
		if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
			http.ServeFile(w, r, file)
			return
		}
	}
	if path.Ext(relative) != "" {
		fail(w, 404, "not_found", "资源不存在")
		return
	}
	http.ServeFile(w, r, filepath.Join(c.assets, "index.html"))
}
