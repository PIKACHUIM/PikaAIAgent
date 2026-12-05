CREATE TABLE IF NOT EXISTS workspace_config_versions (
  device_id TEXT NOT NULL REFERENCES remote_devices(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resources TEXT NOT NULL,
  PRIMARY KEY (device_id, workspace_id, id)
);
CREATE TABLE IF NOT EXISTS workspace_config_heads (
  device_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  PRIMARY KEY (device_id, workspace_id),
  FOREIGN KEY (device_id, workspace_id, version_id) REFERENCES workspace_config_versions(device_id, workspace_id, id) ON DELETE CASCADE
);
