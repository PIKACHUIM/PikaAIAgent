package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"slices"
)

func (c *center) models(w http.ResponseWriter, r *http.Request, userID string) {
	var multiplier float64
	var rawAllowed sql.NullString
	err := c.db.QueryRowContext(r.Context(), `SELECT COALESCE(g.rate_multiplier,1),g.available_models FROM users u LEFT JOIN groups g ON u.group_id=g.id WHERE u.id=$1`, userID).Scan(&multiplier, &rawAllowed)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "unauthorized", "账号不存在")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	var allowed []string
	if rawAllowed.Valid && json.Unmarshal([]byte(rawAllowed.String), &allowed) != nil {
		allowed = nil
	}
	rows, err := c.db.QueryContext(r.Context(), `SELECT id,name,display_name,capabilities,input_price_per_m_tokens,output_price_per_m_tokens,per_request_price FROM models WHERE enabled=1 ORDER BY name ASC`)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, display, rawCapabilities string
		var input, output int64
		var perRequest *int64
		if err := rows.Scan(&id, &name, &display, &rawCapabilities, &input, &output, &perRequest); err != nil {
			databaseFailure(w, err)
			return
		}
		if allowed != nil && !slices.Contains(allowed, name) {
			continue
		}
		var capabilities map[string]bool
		if json.Unmarshal([]byte(rawCapabilities), &capabilities) != nil {
			capabilities = map[string]bool{"chat": true}
		}
		var price any
		if perRequest != nil {
			price = math.Floor(float64(*perRequest)*multiplier + 0.5)
		}
		out = append(out, map[string]any{"id": id, "name": name, "display_name": display, "capabilities": capabilities, "rate_multiplier": multiplier, "input_price_per_m_tokens_micros": math.Floor(float64(input)*multiplier + 0.5), "output_price_per_m_tokens_micros": math.Floor(float64(output)*multiplier + 0.5), "per_request_price_micros": price})
	}
	if err = rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"models": out, "rate_multiplier": multiplier})
}
