-- talorys：记忆历史版本
CREATE TABLE IF NOT EXISTS memory_versions (
	id TEXT PRIMARY KEY,
	memory_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	key TEXT NOT NULL,
	content TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_versions_memory ON memory_versions(memory_id, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_versions_user ON memory_versions(user_id);
