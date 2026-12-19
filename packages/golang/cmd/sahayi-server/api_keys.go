package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

type apiKeySummary struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Prefix   string  `json:"prefix"`
	Status   string  `json:"status"`
	Quota    *int64  `json:"quota_micros"`
	Expires  *string `json:"expires_at"`
	LastUsed *string `json:"last_used_at"`
	Created  string  `json:"created_at"`
}

func (c *center) listAPIKeys(w http.ResponseWriter, r *http.Request, user string) {
	rows, err := c.db.QueryContext(r.Context(), `SELECT id,name,key_prefix,status,quota_micros,expires_at,last_used_at,created_at FROM api_keys WHERE user_id=$1 ORDER BY created_at DESC,id ASC`, user)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	keys := []apiKeySummary{}
	for rows.Next() {
		var key apiKeySummary
		if err := rows.Scan(&key.ID, &key.Name, &key.Prefix, &key.Status, &key.Quota, &key.Expires, &key.LastUsed, &key.Created); err != nil {
			databaseFailure(w, err)
			return
		}
		keys = append(keys, key)
	}
	if err := rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"keys": keys})
}

func (c *center) createAPIKey(w http.ResponseWriter, r *http.Request, user string) {
	var input struct {
		Name  string `json:"name"`
		Quota *int64 `json:"quota_micros"`
		Days  int    `json:"expires_in_days"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input) != nil || input.Days < 0 || input.Days > 36500 || (input.Quota != nil && *input.Quota < 0) {
		fail(w, 400, "bad_request", "密钥设置无效")
		return
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		name = "默认密钥"
	}
	now := time.Now().UTC()
	var expiry *string
	if input.Days > 0 {
		value := now.AddDate(0, 0, input.Days).Format(dateFormat)
		expiry = &value
	}
	key := "sk-sahayi-" + randomHex(24)
	id, prefix, created := "key_"+randomHex(12), key[:16], now.Format(dateFormat)
	_, err := c.db.ExecContext(r.Context(), `INSERT INTO api_keys(id,user_id,key_prefix,key_hash,name,quota_micros,expires_at,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`, id, user, prefix, digest(key), name, input.Quota, expiry, created)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]string{"id": id, "name": name, "key": key, "prefix": prefix, "created_at": created})
}

func (c *center) deleteAPIKey(w http.ResponseWriter, r *http.Request, user string) {
	var id string
	err := c.db.QueryRowContext(r.Context(), `DELETE FROM api_keys WHERE id=$1 AND user_id=$2 RETURNING id`, r.PathValue("id"), user).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "密钥不存在")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]bool{"ok": true})
}
