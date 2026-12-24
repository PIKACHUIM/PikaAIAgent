-- The deployment is one organization. Session budgets follow cloud conversations.
ALTER TABLE conversations ADD COLUMN workspace_id TEXT;
ALTER TABLE billing_receipts ADD COLUMN budget_funded INTEGER NOT NULL DEFAULT 1 CONSTRAINT budget_funded CHECK (budget_funded = 1);

CREATE TABLE IF NOT EXISTS budget_limits (
	id TEXT PRIMARY KEY,
	scope TEXT NOT NULL,
	subject_id TEXT NOT NULL,
	model TEXT,
	limit_micros INTEGER CHECK (limit_micros >= 0),
	max_request_micros INTEGER CHECK (max_request_micros >= 0),
	max_requests INTEGER CHECK (max_requests >= 0),
	max_tokens INTEGER CHECK (max_tokens >= 0),
	max_concurrency INTEGER CHECK (max_concurrency >= 0),
	window_seconds INTEGER CHECK (window_seconds > 0),
	rate_multiplier REAL NOT NULL DEFAULT 1 CHECK (rate_multiplier >= 0),
	allowed_models TEXT,
	allowed_providers TEXT,
	revision TEXT NOT NULL,
	updated_by TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

-- A non-null expiry denotes an in-flight hold. Settlement atomically replaces
-- the hold with actual usage alongside the existing receipt and ledger entries.
CREATE TABLE IF NOT EXISTS budget_usage (
	request_id TEXT PRIMARY KEY,
	lease TEXT NOT NULL,
	user_id TEXT NOT NULL,
	api_key_id TEXT,
	model TEXT NOT NULL,
	workspace_id TEXT,
	session_id TEXT,
	cost_micros INTEGER NOT NULL CHECK (cost_micros >= 0),
	tokens INTEGER NOT NULL CHECK (tokens >= 0),
	at_ms INTEGER NOT NULL,
	expires_ms INTEGER,
	-- Named assertions abort the entire D1 batch / PostgreSQL transaction.
	allowed INTEGER NOT NULL DEFAULT 1 CONSTRAINT budget_allowed CHECK (allowed = 1),
	funded INTEGER NOT NULL DEFAULT 1 CONSTRAINT budget_funds CHECK (funded = 1),
	valid_context INTEGER NOT NULL DEFAULT 1 CONSTRAINT budget_context CHECK (valid_context = 1)
);
CREATE INDEX IF NOT EXISTS idx_budget_pending ON budget_usage(expires_ms);
CREATE INDEX IF NOT EXISTS idx_budget_time ON budget_usage(at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_user ON budget_usage(user_id, at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_key ON budget_usage(api_key_id, at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_model ON budget_usage(model, at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_workspace ON budget_usage(workspace_id, at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_session ON budget_usage(session_id, at_ms);
CREATE INDEX IF NOT EXISTS idx_budget_key_logs ON usage_logs(api_key_id, status);
