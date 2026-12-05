package main

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

func queryInt(r *http.Request, key string, fallback, lower, upper int) int {
	value, err := strconv.Atoi(r.URL.Query().Get(key))
	if err != nil {
		return fallback
	}
	return min(upper, max(lower, value))
}

func (c *center) usage(w http.ResponseWriter, r *http.Request, user string) {
	days := queryInt(r, "days", 30, 1, 365)
	since := time.Now().UTC().AddDate(0, 0, -days).Format(dateFormat)
	var summary, logs json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `WITH recent AS (
		SELECT * FROM usage_logs WHERE user_id=$1 AND created_at >= $2
	) SELECT json_build_object('total_cost_micros',COALESCE(SUM(cost_micros),0),
		'total_request_tokens',COALESCE(SUM(request_tokens),0),
		'total_response_tokens',COALESCE(SUM(response_tokens),0),'requests',COUNT(*)),
		(SELECT COALESCE(json_agg(t ORDER BY t.created_at DESC,t.id ASC),'[]'::json) FROM
		 (SELECT * FROM recent ORDER BY created_at DESC,id ASC LIMIT 100) AS t)
	FROM recent`, user, since).Scan(&summary, &logs)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, http.StatusOK, map[string]any{"summary": summary, "logs": logs})
}

func (c *center) ledger(w http.ResponseWriter, r *http.Request, user string) {
	limit := queryInt(r, "limit", 50, 1, 200)
	offset := queryInt(r, "offset", 0, 0, int(^uint(0)>>1))
	var entries json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `SELECT COALESCE(json_agg(t ORDER BY t.created_at DESC,t.id ASC),'[]'::json)
		FROM (SELECT * FROM ledger_entries WHERE user_id=$1 ORDER BY created_at DESC,id ASC LIMIT $2 OFFSET $3) AS t`,
		user, limit, offset).Scan(&entries)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, http.StatusOK, map[string]any{"entries": entries})
}
