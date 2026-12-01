-- 初始数据：默认分组
INSERT OR IGNORE INTO groups (id, name, rate_multiplier, available_models, created_at, updated_at)
VALUES ('default', '默认分组', 1.0, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- 管理分组（管理员使用，倍率 1.0）
INSERT OR IGNORE INTO groups (id, name, rate_multiplier, available_models, created_at, updated_at)
VALUES ('admin', '管理分组', 1.0, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
