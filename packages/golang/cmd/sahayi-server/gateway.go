package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

var gatewayHTTP = &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var errInsufficient = errors.New("insufficient balance")
var errDuplicateCharge = errors.New("request already settled")

type gatewayModel struct {
	name, channel, origin, secret string
	input, output                 int64
	multiplier                    float64
}

func channelSecret(value, key string) (string, error) {
	if !strings.HasPrefix(value, "v1:") {
		return strings.TrimPrefix(value, "plain:"), nil
	}
	parts := strings.Split(value, ":")
	if len(key) != 64 || len(parts) != 3 {
		return "", errors.New("invalid channel key configuration")
	}
	raw, err := hex.DecodeString(key)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce, err := hex.DecodeString(parts[1])
	if err != nil || len(nonce) != gcm.NonceSize() {
		return "", errors.New("invalid channel nonce")
	}
	ciphertext, err := hex.DecodeString(parts[2])
	if err != nil {
		return "", err
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	return string(plain), err
}

// Do not forward a channel credential back into the public center, even
// when an administrator configured its own /v1 gateway as an upstream.
func (c *center) isPublicOrigin(endpoint *url.URL) bool {
	host := strings.TrimSuffix(strings.ToLower(endpoint.Hostname()), ".")
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()) {
		return true
	}
	origin, err := url.Parse(c.origin)
	if err != nil {
		return true
	}
	port := func(u *url.URL) string {
		if u.Port() == "" {
			return "443"
		}
		return u.Port()
	}
	return strings.EqualFold(strings.TrimSuffix(origin.Hostname(), "."), host) && port(origin) == port(endpoint)
}

func (c *center) gatewayChat(w http.ResponseWriter, r *http.Request, user string, keyID *string) {
	started := time.Now()
	_ = http.NewResponseController(w).SetWriteDeadline(started.Add(55 * time.Second))
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
	if err != nil {
		fail(w, 400, "bad_request", "请求体无效或过大")
		return
	}
	var input struct {
		Model    string            `json:"model"`
		Messages []json.RawMessage `json:"messages"`
		Stream   bool              `json:"stream"`
	}
	if json.Unmarshal(raw, &input) != nil || input.Model == "" || len(input.Messages) == 0 {
		fail(w, 400, "bad_request", "缺少 model 或 messages 参数")
		return
	}
	if input.Stream {
		var payload map[string]json.RawMessage
		if err := json.Unmarshal(raw, &payload); err != nil {
			fail(w, 400, "bad_request", "请求格式无效")
			return
		}
		payload["stream_options"] = json.RawMessage(`{"include_usage":true}`)
		raw, err = json.Marshal(payload)
		if err != nil {
			fail(w, 400, "bad_request", "请求格式无效")
			return
		}
	}
	var model gatewayModel
	var allowed sql.NullString
	var canSpend bool
	now := started.UTC().Format(dateFormat)
	err = c.db.QueryRowContext(r.Context(), `SELECT m.name,ch.id,ch.base_url,ch.api_key_encrypted,m.input_price_per_m_tokens,m.output_price_per_m_tokens,CASE WHEN u.role='admin' THEN 1 ELSE COALESCE(g.rate_multiplier,1) END,g.available_models,
 (u.role='admin' OR u.balance_micros>0 OR EXISTS(SELECT 1 FROM subscriptions s WHERE s.user_id=u.id AND s.expires_at>$3 AND s.remaining_quota_micros>0))
 FROM models m JOIN channels ch ON ch.id=m.channel_id JOIN users u ON u.id=$2 LEFT JOIN groups g ON g.id=u.group_id
 WHERE m.name=$1 AND m.enabled=1 AND ch.status='active' AND (ch.cooldown_until IS NULL OR ch.cooldown_until<$3)`, input.Model, user, now).Scan(&model.name, &model.channel, &model.origin, &model.secret, &model.input, &model.output, &model.multiplier, &allowed, &canSpend)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "模型或渠道不可用")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	var names []string
	if allowed.Valid && json.Unmarshal([]byte(allowed.String), &names) == nil && names != nil && !slices.Contains(names, model.name) {
		fail(w, 403, "forbidden", "账号无权使用此模型")
		return
	}
	if !canSpend {
		fail(w, 402, "insufficient_balance", "余额不足，请充值后再试")
		return
	}
	requestID := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if len(requestID) > 128 {
		fail(w, 400, "bad_request", "幂等键过长")
		return
	}
	logID := "usage_" + uuid()
	if requestID != "" {
		logID = "usage_" + digest(user+"\x00"+requestID)
		if _, pending := c.inflightCharges.LoadOrStore(logID, struct{}{}); pending {
			fail(w, 409, "conflict", "该请求正在处理")
			return
		}
		defer c.inflightCharges.Delete(logID)
	}
	var exists bool
	if requestID != "" {
		if err = c.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM usage_logs WHERE id=$1)`, logID).Scan(&exists); err != nil {
			databaseFailure(w, err)
			return
		}
		if exists {
			fail(w, 409, "conflict", "该请求已结算")
			return
		}
	}
	endpoint, err := url.Parse(model.origin)
	if err != nil || endpoint.Scheme != "https" || endpoint.Hostname() == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" || c.isPublicOrigin(endpoint) {
		fail(w, 503, "no_channel", "渠道地址配置无效")
		return
	}
	key, err := channelSecret(model.secret, os.Getenv("ENCRYPTION_KEY"))
	if err != nil {
		fail(w, 503, "no_channel", "渠道凭证配置无效")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint.JoinPath("chat/completions").String(), bytes.NewReader(raw))
	if err != nil {
		fail(w, 503, "no_channel", "渠道地址配置无效")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	if requestID != "" {
		// The upstream may also support deduplication. Scope its key to this account.
		req.Header.Set("Idempotency-Key", logID)
	}
	resp, err := gatewayHTTP.Do(req)
	if err != nil {
		fail(w, 502, "upstream_error", "上游请求失败")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fail(w, 502, "upstream_error", "上游拒绝请求")
		return
	}
	const limit = 2 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) > limit {
		fail(w, 502, "upstream_error", "上游响应无效或过大")
		return
	}
	usage, err := readGatewayUsage(body, input.Stream)
	if err != nil {
		fail(w, 502, "upstream_error", "上游响应缺少有效用量")
		return
	}
	amount := math.Floor((float64(usage.Input)*float64(model.input)+float64(usage.Output)*float64(model.output))*model.multiplier/1e6 + 0.5)
	if math.IsNaN(amount) || amount < 0 || amount >= float64(math.MaxInt64) {
		fail(w, 502, "upstream_error", "用量超出结算范围")
		return
	}
	settleCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	err = c.settleGateway(settleCtx, user, keyID, logID, model, usage.Input, usage.Output, int64(amount), time.Since(started).Milliseconds())
	switch {
	case errors.Is(err, errDuplicateCharge):
		fail(w, 409, "conflict", "该请求已结算")
		return
	case errors.Is(err, errInsufficient):
		fail(w, 402, "insufficient_balance", "余额不足，请充值后再试")
		return
	case err != nil:
		databaseFailure(w, err)
		return
	}
	if input.Stream {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
		return
	}
	respond(w, http.StatusOK, json.RawMessage(body))
}

type gatewayUsage struct {
	Input  int64 `json:"prompt_tokens"`
	Output int64 `json:"completion_tokens"`
}

func readGatewayUsage(body []byte, stream bool) (gatewayUsage, error) {
	var usage *gatewayUsage
	parse := func(payload []byte) error {
		var frame struct {
			Usage *struct {
				Input  *int64 `json:"prompt_tokens"`
				Output *int64 `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(payload, &frame); err != nil {
			return err
		}
		if frame.Usage != nil {
			if frame.Usage.Input == nil || frame.Usage.Output == nil {
				return errors.New("incomplete upstream usage")
			}
			usage = &gatewayUsage{Input: *frame.Usage.Input, Output: *frame.Usage.Output}
		}
		return nil
	}
	if stream {
		scanner := bufio.NewScanner(bytes.NewReader(body))
		scanner.Buffer(make([]byte, 4096), 1<<20)
		done := false
		for scanner.Scan() {
			payload, ok := bytes.CutPrefix(scanner.Bytes(), []byte("data:"))
			if !ok {
				continue
			}
			payload = bytes.TrimSpace(payload)
			if bytes.Equal(payload, []byte("[DONE]")) {
				done = true
				break
			}
			if err := parse(payload); err != nil {
				return gatewayUsage{}, err
			}
		}
		if err := scanner.Err(); err != nil {
			return gatewayUsage{}, err
		}
		if !done {
			return gatewayUsage{}, errors.New("upstream stream ended before completion")
		}
	} else if err := parse(body); err != nil {
		return gatewayUsage{}, err
	}
	if usage == nil || usage.Input < 0 || usage.Output < 0 {
		return gatewayUsage{}, errors.New("missing or invalid upstream usage")
	}
	return *usage, nil
}

func (c *center) settleGateway(ctx context.Context, user string, keyID *string, logID string, model gatewayModel, input, output, cost, duration int64) error {
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().UTC().Format(dateFormat)
	var role string
	var balance int64
	if err = tx.QueryRowContext(ctx, `SELECT role,balance_micros FROM users WHERE id=$1 FOR UPDATE`, user).Scan(&role, &balance); err != nil {
		return err
	}
	if keyID != nil {
		var quota *int64
		if err = tx.QueryRowContext(ctx, `SELECT quota_micros FROM api_keys WHERE id=$1 AND user_id=$2 AND status='active' AND (expires_at IS NULL OR expires_at>$3) FOR UPDATE`, *keyID, user, now).Scan(&quota); err != nil {
			return err
		}
		if quota != nil {
			var spent int64
			if err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(cost_micros),0) FROM usage_logs WHERE api_key_id=$1`, *keyID).Scan(&spent); err != nil {
				return err
			}
			if cost > max(int64(0), *quota-spent) {
				return errInsufficient
			}
		}
	}
	var inserted string
	err = tx.QueryRowContext(ctx, `INSERT INTO usage_logs(id,user_id,api_key_id,model,channel_id,request_tokens,response_tokens,cost_micros,request_duration_ms,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING RETURNING id`, logID, user, keyID, model.name, model.channel, input, output, cost, duration, now).Scan(&inserted)
	if errors.Is(err, sql.ErrNoRows) {
		return errDuplicateCharge
	}
	if err != nil {
		return err
	}
	if role == "admin" || cost == 0 {
		return tx.Commit()
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,remaining_quota_micros FROM subscriptions WHERE user_id=$1 AND expires_at>$2 AND remaining_quota_micros>0 ORDER BY expires_at DESC,id ASC FOR UPDATE`, user, now)
	if err != nil {
		return err
	}
	remaining := cost
	type debit struct {
		id     string
		amount int64
	}
	var debits []debit
	for rows.Next() {
		var d debit
		if err = rows.Scan(&d.id, &d.amount); err != nil {
			rows.Close()
			return err
		}
		d.amount = min(d.amount, remaining)
		remaining -= d.amount
		debits = append(debits, d)
		if remaining == 0 {
			break
		}
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	if remaining > max(int64(0), balance) {
		return errInsufficient
	}
	for _, d := range debits {
		if _, err = tx.ExecContext(ctx, `UPDATE subscriptions SET remaining_quota_micros=remaining_quota_micros-$1,updated_at=$2 WHERE id=$3`, d.amount, now, d.id); err != nil {
			return err
		}
	}
	if remaining > 0 {
		if _, err = tx.ExecContext(ctx, `UPDATE users SET balance_micros=$1,updated_at=$2 WHERE id=$3`, balance-remaining, now, user); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO ledger_entries(id,user_id,entry_type,amount_micros,balance_before_micros,balance_after_micros,reference_id,notes,created_at) VALUES($1,$2,'usage',$3,$4,$5,$6,$7,$8)`, "led_"+uuid(), user, -remaining, balance, balance-remaining, logID, "模型 "+model.name+" 调用消耗", now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (c *center) gatewayModels(w http.ResponseWriter, r *http.Request, _ string, _ *string) {
	rows, err := c.db.QueryContext(r.Context(), `SELECT name,display_name,channel_id,created_at,capabilities,input_price_per_m_tokens,output_price_per_m_tokens,per_request_price FROM models WHERE enabled=1 ORDER BY name ASC`)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	data := []map[string]any{}
	for rows.Next() {
		var name, display, channel, created, capabilities string
		var input, output int64
		var perRequest *int64
		if err := rows.Scan(&name, &display, &channel, &created, &capabilities, &input, &output, &perRequest); err != nil {
			databaseFailure(w, err)
			return
		}
		var flags map[string]bool
		if err := json.Unmarshal([]byte(capabilities), &flags); err != nil || flags == nil {
			flags = map[string]bool{"chat": true}
		}
		var timestamp *int64
		if parsed, err := time.Parse(time.RFC3339Nano, created); err == nil {
			seconds := parsed.Unix()
			timestamp = &seconds
		}
		data = append(data, map[string]any{
			"id": name, "object": "model", "display_name": display, "owned_by": channel,
			"created": timestamp, "capabilities": flags,
			"pricing": map[string]any{"input_per_m_tokens_micros": input, "output_per_m_tokens_micros": output, "per_request_micros": perRequest},
		})
	}
	if err := rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, http.StatusOK, map[string]any{"object": "list", "data": data})
}

func (c *center) gatewayIdentity(next func(http.ResponseWriter, *http.Request, string, *string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := bearer(r)
		if token == "" {
			token = r.Header.Get("X-API-Key")
		}
		if !strings.HasPrefix(token, "sk-sahayi-") {
			c.account(func(w http.ResponseWriter, r *http.Request, user string) { next(w, r, user, nil) })(w, r)
			return
		}
		var id, user string
		err := c.db.QueryRowContext(r.Context(), `SELECT k.id,k.user_id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=$1 AND k.status='active' AND u.status='active' AND (k.expires_at IS NULL OR k.expires_at>$2)`, digest(token), time.Now().UTC().Format(dateFormat)).Scan(&id, &user)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 401, "unauthorized", "API Key 无效或已过期")
			return
		}
		if err != nil {
			databaseFailure(w, err)
			return
		}
		next(w, r, user, &id)
	}
}
