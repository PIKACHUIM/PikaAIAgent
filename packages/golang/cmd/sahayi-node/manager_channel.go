package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"slices"
	"time"

	"sahayiai/remote/manager"
)

// A pending exchange belongs to a single node socket. It is consumed before
// dispatch (including on failure), and never carried over on reconnect.
type exchange struct {
	key     *manager.SessionCipher
	expires time.Time
}
type managerChannel map[string]exchange

func (pending managerChannel) handle(ctx context.Context, cfg nodeConfig, f fileRequest) map[string]string {
	id := f.RequestID
	out := map[string]string{"type": "manager_result", "request_id": id}
	fail := func(code string) map[string]string { out["error"] = code; return out }
	if !remoteSessionID.MatchString(id) || (cfg.PairingKey == "") != cfg.TrustRelay {
		return fail("unauthorized")
	}
	now := time.Now()
	for k, v := range pending {
		if !now.Before(v.expires) {
			delete(pending, k)
		}
	}
	if f.Type == "manager_handshake" {
		if _, ok := pending[id]; ok {
			return fail("duplicate")
		}
		if len(pending) >= 64 {
			return fail("busy")
		}
		private, public, err := manager.NewHandshake()
		if err != nil {
			return fail("unavailable")
		}
		key, err := manager.DeriveSession(private, f.ClientPub, cfg.DeviceID, id, cfg.PairingKey)
		if err != nil {
			return fail("unauthorized")
		}
		pending[id] = exchange{key, now.Add(15 * time.Second)}
		out["node_pub"] = public
		return out
	}
	e, ok := pending[id]
	if !ok {
		return fail("expired")
	}
	delete(pending, id)
	plain, err := e.key.Open("request", f.Nonce, f.Ciphertext)
	if err != nil {
		return fail("unauthorized")
	}
	var req manager.Request
	result := manager.Result{Error: "invalid_request"}
	decoder := json.NewDecoder(bytes.NewReader(plain))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) == nil && decoder.Decode(new(any)) == io.EOF {
		if cfg.Managers[req.ManagerID].provider == "kettu" && req.Workspace != "" && !slices.Contains(cfg.Workspaces, req.Workspace) {
			result.Error = "permission_denied"
		} else {
			work, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			result = cfg.Managers.dispatch(work, req, cfg.AllowReplies)
		}
	}
	result.ID = id
	data, err := json.Marshal(result)
	if err != nil || len(data) > 48000 {
		data, _ = json.Marshal(manager.Result{ID: id, Error: "frame_too_large"})
	}
	out["nonce"], out["ciphertext"], err = e.key.Seal("result", data)
	if err != nil {
		return fail("unavailable")
	}
	return out
}
