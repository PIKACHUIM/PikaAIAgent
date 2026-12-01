-- P8：默认套餐（管理员可在管理台继续维护）
INSERT OR IGNORE INTO plans (id, name, price_micros, period_days, included_quota_micros, available_models, available_groups, created_at, updated_at)
VALUES
	('plan_starter', '入门版', 9900000, 30, 20000000, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
	('plan_pro', '专业版', 29900000, 30, 80000000, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
	('plan_team', '团队版', 99900000, 90, 400000000, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
