-- P7：多角色 agent 团队、运行记录、渠道冷却
ALTER TABLE channels ADD COLUMN cooldown_until TEXT;

CREATE TABLE IF NOT EXISTS agent_teams (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	roles TEXT NOT NULL, -- JSON: [{name, prompt}]
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_teams_user ON agent_teams(user_id);

CREATE TABLE IF NOT EXISTS agent_runs (
	id TEXT PRIMARY KEY,
	team_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	goal TEXT NOT NULL,
	model TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'running', -- running | succeeded | failed
	plan TEXT, -- JSON: [{role, task, output}]
	result TEXT,
	error_message TEXT,
	cost_micros INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_team ON agent_runs(team_id);
