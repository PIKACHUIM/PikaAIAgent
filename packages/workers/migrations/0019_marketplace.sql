-- Approved marketplace catalog entries and user installations (metadata only).
CREATE TABLE IF NOT EXISTS marketplace_entries (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'rule', 'mcp', 'theme', 'plugin')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL,
  source_repo TEXT NOT NULL DEFAULT '',
  license TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  content TEXT NOT NULL DEFAULT '',
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE INDEX IF NOT EXISTS idx_marketplace_entries_approved ON marketplace_entries(approved, kind, id);
CREATE TABLE IF NOT EXISTS marketplace_installs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  version TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  installed_at TEXT NOT NULL,
  UNIQUE(user_id, entry_id),
  UNIQUE(user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_marketplace_installs_user ON marketplace_installs(user_id, installed_at);
