package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

type publicUser struct {
	ID        string  `json:"id"`
	Email     string  `json:"email"`
	Username  string  `json:"username"`
	Avatar    string  `json:"avatar"`
	Role      string  `json:"role"`
	Status    string  `json:"status"`
	GroupID   *string `json:"group_id"`
	Balance   int64   `json:"balance_micros"`
	Verified  bool    `json:"email_verified"`
	CreatedAt string  `json:"created_at"`
}

const userColumns = `id,email,username,COALESCE(avatar,''),role,status,group_id,balance_micros,COALESCE(email_verified_at,'') <> '',created_at`

func (u *publicUser) fields() []any {
	return []any{&u.ID, &u.Email, &u.Username, &u.Avatar, &u.Role, &u.Status, &u.GroupID, &u.Balance, &u.Verified, &u.CreatedAt}
}

func (c *center) me(w http.ResponseWriter, r *http.Request, id string) {
	var user publicUser
	var multiplier float64
	var subscriptions json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `SELECT `+userColumns+`,
		CASE WHEN role='admin' THEN 1 ELSE COALESCE((SELECT rate_multiplier FROM groups WHERE id=users.group_id),1) END,
		(SELECT COALESCE(json_agg(s ORDER BY expires_at DESC,id ASC),'[]'::json) FROM
		 (SELECT id,plan_id,expires_at,remaining_quota_micros FROM subscriptions WHERE user_id=$1 AND expires_at>$2) s)
		FROM users WHERE id=$1 AND status='active'`, id, time.Now().UTC().Format(dateFormat)).Scan(append(user.fields(), &multiplier, &subscriptions)...)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "unauthorized", "账号不可用")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"user": user, "rate_multiplier": multiplier, "subscriptions": subscriptions})
}

func (c *center) signin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || strings.TrimSpace(body.Email) == "" || strings.TrimSpace(body.Password) == "" {
		fail(w, 400, "bad_request", "请输入邮箱和密码")
		return
	}
	var user publicUser
	var password string
	err := c.db.QueryRowContext(r.Context(), `SELECT `+userColumns+`,password FROM users WHERE email=$1`, strings.ToLower(strings.TrimSpace(body.Email))).Scan(append(user.fields(), &password)...)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		databaseFailure(w, err)
		return
	}
	if errors.Is(err, sql.ErrNoRows) || bcrypt.CompareHashAndPassword([]byte(password), []byte(strings.TrimSpace(body.Password))) != nil {
		fail(w, 401, "unauthorized", "邮箱或密码错误")
		return
	}
	if user.Status != "active" {
		fail(w, 401, "unauthorized", "账号已被停用")
		return
	}
	if !user.Verified {
		fail(w, 401, "unauthorized", "邮箱尚未验证，请先完成验证")
		return
	}
	c.issueTokens(w, r, c.db, user)
}

type tokenWriter interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func (c *center) tokens(r *http.Request, store tokenWriter, user publicUser) (map[string]any, error) {
	now := time.Now().UTC()
	access, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": user.ID, "iss": "sahayi", "typ": "access", "role": user.Role, "iat": now.Unix(), "exp": now.Add(7 * 24 * time.Hour).Unix()}).SignedString(c.signingKey)
	if err != nil {
		return nil, err
	}
	refresh := randomHex(32)
	_, err = store.ExecContext(r.Context(), `INSERT INTO refresh_tokens (id,user_id,token,expires_at,device_info,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)`, uuid(), user.ID, refresh, now.Add(30*24*time.Hour).Format(dateFormat), r.UserAgent(), now.Format(dateFormat))
	if err != nil {
		return nil, err
	}
	return map[string]any{"access_token": access, "refresh_token": refresh, "token_type": "Bearer", "expires_in": 604800, "user": user}, nil
}

func (c *center) issueTokens(w http.ResponseWriter, r *http.Request, store tokenWriter, user publicUser) {
	pair, err := c.tokens(r, store, user)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, pair)
}

func readRefresh(w http.ResponseWriter, r *http.Request) string {
	var body struct {
		Token string `json:"refresh_token"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil {
		return ""
	}
	return strings.TrimSpace(body.Token)
}

func (c *center) refresh(w http.ResponseWriter, r *http.Request) {
	token := readRefresh(w, r)
	if token == "" {
		fail(w, 400, "bad_request", "refresh_token不能为空")
		return
	}
	tx, err := c.db.BeginTx(r.Context(), nil)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer tx.Rollback()
	var owner string
	err = tx.QueryRowContext(r.Context(), `DELETE FROM refresh_tokens WHERE token=$1 AND expires_at>$2 RETURNING user_id`, token, time.Now().UTC().Format(dateFormat)).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "unauthorized", "刷新令牌无效或已过期")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	var user publicUser
	err = tx.QueryRowContext(r.Context(), `SELECT `+userColumns+` FROM users WHERE id=$1 AND status='active'`, owner).Scan(user.fields()...)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "unauthorized", "账号不可用")
		return
	}
	if err != nil {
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
	respond(w, 200, pair)
}

func (c *center) signout(w http.ResponseWriter, r *http.Request) {
	if token := readRefresh(w, r); token != "" {
		if _, err := c.db.ExecContext(r.Context(), `DELETE FROM refresh_tokens WHERE token=$1`, token); err != nil {
			databaseFailure(w, err)
			return
		}
	}
	respond(w, 200, map[string]bool{"ok": true})
}
