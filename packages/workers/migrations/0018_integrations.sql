-- One Worker deployment is one organization; policies are scoped to this database.
CREATE TABLE IF NOT EXISTS integration_policies (
	id TEXT PRIMARY KEY,
	provider TEXT NOT NULL CHECK (provider IN ('github', 'cloudflare')),
	resource TEXT NOT NULL,
	actions TEXT NOT NULL,
	user_ids TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	created_by TEXT NOT NULL,
	updated_by TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	UNIQUE (provider, resource)
);

CREATE TABLE IF NOT EXISTS integration_approvals (
	id TEXT PRIMARY KEY,
	actor_user_id TEXT NOT NULL,
	provider TEXT NOT NULL CHECK (provider IN ('github', 'cloudflare')),
	resource TEXT NOT NULL,
	action TEXT NOT NULL,
	target TEXT NOT NULL,
	parameters_hash TEXT NOT NULL,
	parameters_json TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'consumed', 'expired')),
	approved_by TEXT,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_integration_approvals_review ON integration_approvals(state, expires_at, created_at);
CREATE INDEX IF NOT EXISTS idx_integration_approvals_actor ON integration_approvals(actor_user_id, created_at);

CREATE TABLE IF NOT EXISTS integration_audit (
	id TEXT PRIMARY KEY,
	request_id TEXT NOT NULL,
	actor_user_id TEXT NOT NULL,
	approved_by TEXT,
	provider TEXT NOT NULL,
	resource TEXT NOT NULL,
	action TEXT NOT NULL,
	target TEXT NOT NULL,
	outcome TEXT NOT NULL,
	upstream_status INTEGER,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_integration_audit_created ON integration_audit(created_at);
CREATE INDEX IF NOT EXISTS idx_integration_audit_actor ON integration_audit(actor_user_id, created_at);
