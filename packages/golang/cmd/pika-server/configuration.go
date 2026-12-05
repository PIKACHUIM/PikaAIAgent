package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type configurationResource struct {
	table, singular, plural, listPath, itemPath string
	fields                                      []string
}

func (c *center) registerConfiguration(mux *http.ServeMux) {
	resources := []configurationResource{
		{"skills", "skill", "skills", "/api/skills", "/api/skills", []string{"name", "content", "description"}},
		{"rules", "rule", "rules", "/api/skills/rules/all", "/api/skills/rules", []string{"name", "content"}},
		{"mcp_servers", "server", "servers", "/api/skills/mcp/all", "/api/skills/mcp", []string{"name", "url", "transport", "headers"}},
		{"agent_teams", "team", "teams", "/api/agents/teams", "/api/agents/teams", []string{"name", "description", "roles"}},
	}
	for _, resource := range resources {
		mux.HandleFunc("GET "+resource.listPath, c.account(func(w http.ResponseWriter, r *http.Request, user string) { c.listConfiguration(w, r, user, resource) }))
		mux.HandleFunc("POST "+resource.itemPath, c.account(func(w http.ResponseWriter, r *http.Request, user string) { c.changeConfiguration(w, r, user, resource) }))
		for _, method := range []string{"PATCH", "DELETE"} {
			mux.HandleFunc(method+" "+resource.itemPath+"/{id}", c.account(func(w http.ResponseWriter, r *http.Request, user string) { c.changeConfiguration(w, r, user, resource) }))
		}
	}
}

var defaultTeamRoles = []map[string]string{
	{"name": "产品经理", "prompt": "你负责明确需求、拆解目标与验收标准。"},
	{"name": "工程师", "prompt": "你负责给出可落地的技术方案与实现细节。"},
	{"name": "评审", "prompt": "你负责检查风险、遗漏与更简单的替代方案。"},
}

func (resource configurationResource) ownerColumn() string {
	if resource.singular == "team" {
		return "user_id"
	}
	return "owner_id"
}

func (c *center) listConfiguration(w http.ResponseWriter, r *http.Request, user string, resource configurationResource) {
	owner := resource.ownerColumn()
	query := `SELECT row_to_json(t) FROM ` + resource.table + ` AS t WHERE ` + owner + `=$1 OR ` + owner + ` IS NULL ORDER BY created_at DESC,id ASC`
	rows, err := c.db.QueryContext(r.Context(), query, user)
	if err != nil {
		databaseFailure(w, err)
		return
	}
	defer rows.Close()
	entries := []json.RawMessage{}
	for rows.Next() {
		var entry json.RawMessage
		if err := rows.Scan(&entry); err != nil {
			databaseFailure(w, err)
			return
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		databaseFailure(w, err)
		return
	}
	result := map[string]any{resource.plural: entries}
	if resource.singular == "team" {
		result["default_roles"] = defaultTeamRoles
	}
	respond(w, 200, result)
}

func (c *center) changeConfiguration(w http.ResponseWriter, r *http.Request, user string, resource configurationResource) {
	now := time.Now().UTC().Format(dateFormat)
	var role string
	if err := c.db.QueryRowContext(r.Context(), `SELECT role FROM users WHERE id=$1`, user).Scan(&role); err != nil {
		databaseFailure(w, err)
		return
	}
	id := r.PathValue("id")
	ownerColumn := resource.ownerColumn()
	canEditGlobal := role == "admin" && resource.singular != "team"
	if r.Method == http.MethodDelete {
		query := `DELETE FROM ` + resource.table + ` WHERE id=$1 AND (` + ownerColumn + `=$2 OR (` + ownerColumn + ` IS NULL AND $3)) RETURNING id`
		var removed string
		err := c.db.QueryRowContext(r.Context(), query, id, user, canEditGlobal).Scan(&removed)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "not_found", "配置不存在或无权操作")
			return
		}
		if err != nil {
			databaseFailure(w, err)
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	var body map[string]json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&body); err != nil || body == nil {
		fail(w, 400, "bad_request", "配置格式无效")
		return
	}
	var fields []string
	var values []any
	for _, field := range resource.fields {
		raw, exists := body[field]
		if !exists || (field == "transport" && r.Method == http.MethodPatch) {
			continue
		}
		var value string
		if field == "roles" {
			var roles []map[string]string
			if json.Unmarshal(raw, &roles) != nil {
				fail(w, 400, "bad_request", "团队角色格式无效")
				return
			}
			if len(roles) > 6 {
				roles = roles[:6]
			}
			if len(roles) == 0 && r.Method == http.MethodPost {
				roles = defaultTeamRoles
			}
			if roles == nil {
				roles = []map[string]string{}
			}
			data, _ := json.Marshal(roles)
			value = string(data)
		} else if field == "headers" {
			var headers map[string]string
			if json.Unmarshal(raw, &headers) != nil {
				fail(w, 400, "bad_request", "请求头格式无效")
				return
			}
			value = string(raw)
		} else if json.Unmarshal(raw, &value) != nil {
			fail(w, 400, "bad_request", "配置字段格式无效")
			return
		}
		if field == "name" || field == "content" || field == "url" {
			if strings.TrimSpace(value) == "" {
				fail(w, 400, "bad_request", "名称和内容不能为空")
				return
			}
		}
		fields = append(fields, field)
		values = append(values, value)
	}
	if r.Method == http.MethodPatch && resource.singular != "team" {
		if raw, ok := body["enabled"]; ok {
			var enabled bool
			if json.Unmarshal(raw, &enabled) != nil {
				fail(w, 400, "bad_request", "启用状态无效")
				return
			}
			number := 0
			if enabled {
				number = 1
			}
			fields = append(fields, "enabled")
			values = append(values, number)
		}
	}
	var result json.RawMessage
	var err error
	if r.Method == http.MethodPost {
		required := "content"
		if resource.singular == "server" {
			required = "url"
		}
		if len(body["name"]) == 0 || (resource.singular != "team" && len(body[required]) == 0) {
			fail(w, 400, "bad_request", "缺少必填字段")
			return
		}
		var owner any = user
		if canEditGlobal && string(body["global"]) == "true" {
			owner = nil
		}
		if resource.singular == "team" && len(body["roles"]) == 0 {
			data, _ := json.Marshal(defaultTeamRoles)
			fields = append(fields, "roles")
			values = append(values, string(data))
		}
		fields = append(fields, "id", ownerColumn, "created_at", "updated_at")
		values = append(values, uuid(), owner, now, now)
		markers := make([]string, len(fields))
		for i := range markers {
			markers[i] = fmt.Sprintf("$%d", i+1)
		}
		query := `INSERT INTO ` + resource.table + ` AS t (` + strings.Join(fields, ",") + `) VALUES (` + strings.Join(markers, ",") + `) RETURNING row_to_json(t)`
		err = c.db.QueryRowContext(r.Context(), query, values...).Scan(&result)
	} else {
		fields = append(fields, "updated_at")
		values = append(values, now)
		setters := make([]string, len(fields))
		for i, field := range fields {
			setters[i] = fmt.Sprintf("%s=$%d", field, i+1)
		}
		condition := fmt.Sprintf(` WHERE id=$%d AND (%s=$%d OR (%s IS NULL AND $%d)) RETURNING row_to_json(t)`, len(values)+1, ownerColumn, len(values)+2, ownerColumn, len(values)+3)
		query := `UPDATE ` + resource.table + ` AS t SET ` + strings.Join(setters, ",") + condition
		err = c.db.QueryRowContext(r.Context(), query, append(values, id, user, canEditGlobal)...).Scan(&result)
	}
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "not_found", "配置不存在或无权操作")
		return
	}
	if err != nil {
		databaseFailure(w, err)
		return
	}
	respond(w, 200, map[string]any{resource.singular: result})
}
