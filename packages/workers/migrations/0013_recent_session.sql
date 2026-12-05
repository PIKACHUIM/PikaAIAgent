CREATE TABLE IF NOT EXISTS remote_recent_sessions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES remote_devices(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  runtime_id TEXT NOT NULL,
  session_id TEXT NOT NULL
);
