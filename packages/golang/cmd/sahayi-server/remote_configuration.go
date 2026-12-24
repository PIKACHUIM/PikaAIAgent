package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"
)

const workspaceConfigPath = prefix + "/devices/{device}/workspaces/{workspace}/config/"

func (c *center) registerRemoteConfiguration(mux *http.ServeMux) {
	mux.HandleFunc("GET "+prefix+"/recent-session", c.account(c.recentSession))
	mux.HandleFunc("PUT "+prefix+"/recent-session", c.account(c.recentSession))
	mux.HandleFunc("GET "+workspaceConfigPath+"current", c.currentConfig)
	mux.HandleFunc("GET "+workspaceConfigPath+"catalog", c.workspaceAccount(c.configCatalog))
	mux.HandleFunc("GET "+workspaceConfigPath+"versions", c.workspaceAccount(c.configVersions))
	mux.HandleFunc("POST "+workspaceConfigPath+"versions", c.workspaceAccount(c.createConfigVersion))
	mux.HandleFunc("PUT "+workspaceConfigPath+"active/{version}", c.workspaceAccount(c.activateConfigVersion))
}

func validLocator(id string, limit int) bool {
	return id != "" && len(utf16.Encode([]rune(id))) <= limit && strings.IndexFunc(id, func(r rune) bool { return r < 32 || r == 127 }) == -1
}

func readStrictJSON(w http.ResponseWriter, r *http.Request, limit int64, dst any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	d.DisallowUnknownFields()
	return d.Decode(dst) == nil && d.Decode(new(any)) == io.EOF
}

type sessionLocator struct {
	Device    string `json:"device_id"`
	Workspace string `json:"workspace_id"`
	Runtime   string `json:"runtime_id"`
	Session   string `json:"session_id"`
}

func (c *center) recentSession(w http.ResponseWriter, r *http.Request, user string) {
	var loc sessionLocator
	if r.Method == http.MethodPut {
		if !readStrictJSON(w, r, 4096, &loc) || !devicePattern.MatchString(loc.Device) || !validLocator(loc.Workspace, 256) || !validLocator(loc.Runtime, 256) || !validLocator(loc.Session, 256) {
			fail(w, 400, "bad_request", "会话标识无效")
			return
		}
		var saved string
		err := c.db.QueryRowContext(r.Context(), `INSERT INTO remote_recent_sessions(user_id,device_id,workspace_id,runtime_id,session_id)
			SELECT user_id,id,$3,$4,$5 FROM remote_devices WHERE user_id=$1 AND id=$2 AND revoked_at IS NULL
			ON CONFLICT (user_id) DO UPDATE SET device_id=EXCLUDED.device_id,workspace_id=EXCLUDED.workspace_id,
			runtime_id=EXCLUDED.runtime_id,session_id=EXCLUDED.session_id RETURNING user_id`, user, loc.Device, loc.Workspace, loc.Runtime, loc.Session).Scan(&saved)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "not_found", "设备不存在")
		} else if err != nil {
			databaseFailure(w, err)
		} else {
			respond(w, 204, nil)
		}
		return
	}
	err := c.db.QueryRowContext(r.Context(), `SELECT s.device_id,s.workspace_id,s.runtime_id,s.session_id FROM remote_recent_sessions s
		JOIN remote_devices d ON d.id=s.device_id AND d.user_id=s.user_id WHERE s.user_id=$1 AND d.revoked_at IS NULL`, user).Scan(&loc.Device, &loc.Workspace, &loc.Runtime, &loc.Session)
	if errors.Is(err, sql.ErrNoRows) {
		respond(w, 200, map[string]any{"session": nil})
	} else if err != nil {
		databaseFailure(w, err)
	} else {
		respond(w, 200, map[string]any{"session": loc})
	}
}

// Only the node may fetch the active snapshot. A missing version is distinct
// from a revoked device: the former can run with its local defaults.
func (c *center) currentConfig(w http.ResponseWriter, r *http.Request) {
	token := bearer(r)
	if !tokenPattern.MatchString(token) {
		fail(w, 401, "unauthorized", "设备凭证无效")
		return
	}
	var version json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `SELECT CASE WHEN v.id IS NULL THEN 'null'::json ELSE
		json_build_object('id',v.id,'created_at',v.created_at,'resources',v.resources::json) END
		FROM remote_devices d JOIN users u ON u.id=d.user_id
		LEFT JOIN workspace_config_heads h ON h.device_id=d.id AND h.workspace_id=$3
		LEFT JOIN workspace_config_versions v ON v.device_id=h.device_id AND v.workspace_id=h.workspace_id AND v.id=h.version_id
		WHERE d.id=$1 AND d.token_hash=$2 AND d.revoked_at IS NULL AND u.status='active'`, r.PathValue("device"), digest(token), r.PathValue("workspace")).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "unauthorized", "设备凭证无效")
	} else if err != nil {
		databaseFailure(w, err)
	} else {
		respond(w, 200, map[string]any{"version": version})
	}
}

func (c *center) workspaceAccount(next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return c.account(func(w http.ResponseWriter, r *http.Request, user string) {
		if !validLocator(r.PathValue("workspace"), 256) {
			fail(w, 400, "bad_request", "工作区标识无效")
			return
		}
		var owned bool
		err := c.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM remote_devices WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL)`, r.PathValue("device"), user).Scan(&owned)
		if err != nil {
			databaseFailure(w, err)
		} else if !owned {
			fail(w, 404, "not_found", "设备不存在")
		} else {
			next(w, r, user)
		}
	})
}

// Only portable fields are exposed. MCP addresses and headers must stay local;
// sahayi-node resolves the ID using its own per-workspace grants.
const visibleConfigResources = `
	SELECT 'skill' AS kind,id,name,content,NULL::text AS roles FROM skills WHERE enabled=1 AND (owner_id=$1 OR owner_id IS NULL)
	UNION ALL SELECT 'rule',id,name,content,NULL FROM rules WHERE enabled=1 AND (owner_id=$1 OR owner_id IS NULL)
	UNION ALL SELECT 'expert',id,name,NULL,roles FROM agent_teams WHERE user_id=$1
	UNION ALL SELECT 'mcp',id,name,NULL,NULL FROM mcp_servers WHERE enabled=1 AND (owner_id=$1 OR owner_id IS NULL)`

func (c *center) configCatalog(w http.ResponseWriter, r *http.Request, user string) {
	var resources json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `WITH visible AS (`+visibleConfigResources+`)
		SELECT COALESCE(json_agg(t ORDER BY kind,name,id),'[]'::json) FROM (SELECT kind,id,name FROM visible) t`, user).Scan(&resources)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"resources": resources})
}

func (c *center) configVersions(w http.ResponseWriter, r *http.Request, _ string) {
	var versions json.RawMessage
	err := c.db.QueryRowContext(r.Context(), `SELECT COALESCE(json_agg(json_build_object('id',v.id,'created_at',v.created_at,'active',h.version_id IS NOT NULL)
		ORDER BY v.created_at DESC,v.id ASC),'[]'::json) FROM workspace_config_versions v
		LEFT JOIN workspace_config_heads h ON h.device_id=v.device_id AND h.workspace_id=v.workspace_id AND h.version_id=v.id
		WHERE v.device_id=$1 AND v.workspace_id=$2`, r.PathValue("device"), r.PathValue("workspace")).Scan(&versions)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{"versions": versions})
}

type configRef struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

func (c *center) createConfigVersion(w http.ResponseWriter, r *http.Request, user string) {
	var input struct {
		Resources []configRef `json:"resources"`
	}
	if !readStrictJSON(w, r, 16<<10, &input) || input.Resources == nil || len(input.Resources) > 32 {
		fail(w, 400, "bad_request", "资源列表无效")
		return
	}
	for _, ref := range input.Resources {
		if !validLocator(ref.ID, 128) || (ref.Kind != "skill" && ref.Kind != "rule" && ref.Kind != "expert" && ref.Kind != "mcp") {
			fail(w, 400, "bad_request", "资源标识无效")
			return
		}
	}
	refs, _ := json.Marshal(input.Resources)
	// Resolve all references in one query and retain their requested order.
	rows, err := c.db.QueryContext(r.Context(), `WITH visible AS (`+visibleConfigResources+`)
		SELECT v.kind,v.id,v.name,v.content,v.roles FROM json_array_elements($2::json) WITH ORDINALITY AS r(ref,ord)
		JOIN visible v ON v.kind=r.ref->>'kind' AND v.id=r.ref->>'id' ORDER BY r.ord`, user, string(refs))
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	resources := make([]map[string]any, 0, len(input.Resources))
	for rows.Next() {
		var kind, id, name string
		var content, rawRoles *string
		if err = rows.Scan(&kind, &id, &name, &content, &rawRoles); err != nil {
			databaseFailure(w, err)
			return
		}
		entry := map[string]any{"kind": kind, "id": id, "name": name}
		if content != nil {
			entry["content"] = *content
		}
		if rawRoles != nil {
			roles, ok := snapshotRoles(*rawRoles)
			if !ok {
				fail(w, 400, "bad_request", "团队角色格式无效")
				return
			}
			entry["roles"] = roles
		}
		resources = append(resources, entry)
	}
	if err = rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	if len(resources) != len(input.Resources) {
		fail(w, 404, "not_found", "所选资源不可用")
		return
	}
	data, err := json.Marshal(resources)
	if err != nil || len(data) > 256<<10 {
		fail(w, 400, "bad_request", "版本内容超过 256 KiB")
		return
	}
	id := uuid()
	_, err = c.db.ExecContext(r.Context(), `INSERT INTO workspace_config_versions(device_id,workspace_id,id,created_at,resources) VALUES ($1,$2,$3,$4,$5)`, r.PathValue("device"), r.PathValue("workspace"), id, time.Now().UTC().Format(dateFormat), string(data))
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 201, map[string]string{"id": id})
}

type snapshotRole struct {
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
}

func snapshotRoles(raw string) ([]snapshotRole, bool) {
	var roles []snapshotRole
	if json.Unmarshal([]byte(raw), &roles) != nil || roles == nil || len(roles) > 6 {
		return nil, false
	}
	seen := map[string]bool{}
	for i := range roles {
		role := &roles[i]
		role.Name, role.Prompt = strings.TrimSpace(role.Name), strings.TrimSpace(role.Prompt)
		if !validLocator(role.Name, 80) || seen[role.Name] || len(utf16.Encode([]rune(role.Prompt))) > 4000 {
			return nil, false
		}
		seen[role.Name] = true
	}
	return roles, true
}

func (c *center) activateConfigVersion(w http.ResponseWriter, r *http.Request, _ string) {
	var id string
	err := c.db.QueryRowContext(r.Context(), `INSERT INTO workspace_config_heads(device_id,workspace_id,version_id)
		SELECT device_id,workspace_id,id FROM workspace_config_versions WHERE device_id=$1 AND workspace_id=$2 AND id=$3
		ON CONFLICT(device_id,workspace_id) DO UPDATE SET version_id=EXCLUDED.version_id RETURNING version_id`,
		r.PathValue("device"), r.PathValue("workspace"), r.PathValue("version")).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "此工作区没有该版本")
	} else if err != nil {
		databaseFailure(w, err)
	} else {
		respond(w, 200, map[string]string{"version_id": id})
	}
}
