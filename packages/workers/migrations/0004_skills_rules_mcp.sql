-- Skills / Rules / MCP
CREATE TABLE IF NOT EXISTS skills (
	id TEXT PRIMARY KEY,
	owner_id TEXT, -- NULL = 全局/管理员共享
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	content TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT 'manual', -- manual | skillhub
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skills_owner ON skills(owner_id);

CREATE TABLE IF NOT EXISTS rules (
	id TEXT PRIMARY KEY,
	owner_id TEXT,
	name TEXT NOT NULL,
	content TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rules_owner ON rules(owner_id);

CREATE TABLE IF NOT EXISTS mcp_servers (
	id TEXT PRIMARY KEY,
	owner_id TEXT,
	name TEXT NOT NULL,
	url TEXT NOT NULL,
	transport TEXT NOT NULL DEFAULT 'streamable-http',
	headers TEXT, -- JSON
	enabled INTEGER NOT NULL DEFAULT 1,
	last_status TEXT,
	last_checked_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_owner ON mcp_servers(owner_id);
