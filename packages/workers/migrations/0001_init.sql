-- Sahayi 初始化迁移
-- 支持 D1（SQLite）和 PostgreSQL

-- 用户表（带角色、状态、分组、余额）
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE,
	username TEXT NOT NULL UNIQUE,
	password TEXT NOT NULL,
	avatar TEXT DEFAULT '',
	email_verified_at TEXT,
	role TEXT NOT NULL DEFAULT 'user', -- 'user' | 'admin'
	status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'suspended' | 'banned'
	group_id TEXT, -- 分组，用于倍率管理
	balance_micros INTEGER NOT NULL DEFAULT 0, -- 单位：微元（百万分之一元）
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_group_id ON users(group_id);

-- 聊天会话
CREATE TABLE IF NOT EXISTS conversations (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	starred INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_user_id ON conversations(user_id);

-- 聊天消息（增加 model、usage）
CREATE TABLE IF NOT EXISTS messages (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	conversation_id TEXT NOT NULL,
	role TEXT NOT NULL, -- 'user' | 'assistant'
	message TEXT NOT NULL,
	model TEXT, -- 使用的模型
	usage TEXT, -- JSON: {"prompt_tokens": N, "completion_tokens": N}
	files TEXT, -- JSON 数组：[{url, mimeType, fileName, size}]
	generated_image_urls TEXT, -- JSON 数组
	search_results TEXT, -- JSON 数组
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_role ON messages(role);

-- 文件
CREATE TABLE IF NOT EXISTS files (
	id TEXT PRIMARY KEY,
	url TEXT NOT NULL,
	mime_type TEXT NOT NULL,
	file_name TEXT NOT NULL,
	size INTEGER NOT NULL, -- 字节数
	user_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_user_id ON files(user_id);

-- 刷新令牌
CREATE TABLE IF NOT EXISTS refresh_tokens (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	token TEXT NOT NULL UNIQUE,
	expires_at TEXT NOT NULL,
	device_info TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token ON refresh_tokens(token);

-- 验证码
CREATE TABLE IF NOT EXISTS verification_codes (
	id TEXT PRIMARY KEY,
	code TEXT NOT NULL,
	type TEXT NOT NULL, -- 'signup' | 'signin'
	email TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	used_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_verification_codes_email_type ON verification_codes(email, type);

-- 扫码登录
CREATE TABLE IF NOT EXISTS qr_code_logins (
	id TEXT PRIMARY KEY,
	status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED'
	user_id TEXT,
	content TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	scanned_at TEXT,
	confirmed_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qr_code_logins_status ON qr_code_logins(status);

-- 上游渠道（OpenAI、Grok、MiniMax 等）
CREATE TABLE IF NOT EXISTS channels (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	type TEXT NOT NULL, -- 'openai' | 'grok' | 'minimax' | ...
	base_url TEXT NOT NULL,
	api_key_encrypted TEXT NOT NULL, -- 加密后的 API Key
	weight INTEGER NOT NULL DEFAULT 100, -- 负载均衡权重
	status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'paused' | 'error'
	supported_models TEXT NOT NULL, -- JSON 数组：["gpt-4o", "gpt-4o-mini", ...]
	error_message TEXT, -- 最后一次错误信息
	tested_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channels_type ON channels(type);
CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(status);

-- 模型
CREATE TABLE IF NOT EXISTS models (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL UNIQUE, -- 'gpt-4o', 'gpt-4o-mini', 'grok-4.5', ...
	display_name TEXT NOT NULL,
	capabilities TEXT NOT NULL, -- JSON: {"chat": true, "image": false, "video": false}
	channel_id TEXT NOT NULL, -- 对应的渠道
	input_price_per_m_tokens INTEGER NOT NULL, -- 每百万 token 的输入价格（微元）
	output_price_per_m_tokens INTEGER NOT NULL,
	per_request_price INTEGER, -- 按次计费（微元），用于图像/视频
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_models_name ON models(name);
CREATE INDEX IF NOT EXISTS idx_models_channel_id ON models(channel_id);

-- 用户分组（倍率）
CREATE TABLE IF NOT EXISTS groups (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	rate_multiplier REAL NOT NULL DEFAULT 1.0, -- 1.0 = 原价，2.0 = 2 倍
	available_models TEXT, -- JSON 数组，null = 所有，或指定模型列表
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

-- 用户 API Key（Sahayi 云端生成的）
CREATE TABLE IF NOT EXISTS api_keys (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	key_prefix TEXT NOT NULL, -- 'pk-xxx...'
	key_hash TEXT NOT NULL UNIQUE, -- SHA-256 哈希
	name TEXT NOT NULL,
	quota_micros INTEGER, -- NULL = 无上限
	expires_at TEXT,
	status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'revoked'
	last_used_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_status ON api_keys(status);

-- 套餐
CREATE TABLE IF NOT EXISTS plans (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	price_micros INTEGER NOT NULL, -- 单次购买价格
	period_days INTEGER NOT NULL, -- 有效期天数，0 = 永久
	included_quota_micros INTEGER NOT NULL, -- 包含额度
	available_models TEXT, -- JSON 数组，null = 所有
	available_groups TEXT, -- JSON 数组，null = 所有
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

-- 用户订阅
CREATE TABLE IF NOT EXISTS subscriptions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	plan_id TEXT NOT NULL,
	started_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	remaining_quota_micros INTEGER NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_expires_at ON subscriptions(expires_at);

-- 兑换码
CREATE TABLE IF NOT EXISTS redeem_codes (
	id TEXT PRIMARY KEY,
	code TEXT NOT NULL UNIQUE,
	code_type TEXT NOT NULL, -- 'quota' | 'plan'
	value_micros INTEGER, -- 额度值，仅 quota 类型
	plan_id TEXT, -- 套餐 ID，仅 plan 类型
	max_uses INTEGER, -- NULL = 无限制
	uses INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'expired' | 'disabled'
	expires_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redeem_codes_code ON redeem_codes(code);
CREATE INDEX IF NOT EXISTS idx_redeem_codes_status ON redeem_codes(status);

-- 用量日志
CREATE TABLE IF NOT EXISTS usage_logs (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	api_key_id TEXT, -- 如果用 API Key 请求则记录
	model TEXT NOT NULL,
	channel_id TEXT NOT NULL,
	request_tokens INTEGER NOT NULL,
	response_tokens INTEGER NOT NULL,
	cost_micros INTEGER NOT NULL, -- 实际扣费
	status TEXT NOT NULL DEFAULT 'success', -- 'success' | 'rate_limited' | 'error'
	error_message TEXT,
	request_duration_ms INTEGER, -- 请求耗时
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_logs_user_id ON usage_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_usage_logs_model ON usage_logs(model);
CREATE INDEX IF NOT EXISTS idx_usage_logs_created_at ON usage_logs(created_at);

-- 账本（余额变更记录）
CREATE TABLE IF NOT EXISTS ledger_entries (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	entry_type TEXT NOT NULL, -- 'purchase' | 'usage' | 'refund' | 'manual_adjust'
	amount_micros INTEGER NOT NULL,
	balance_before_micros INTEGER NOT NULL,
	balance_after_micros INTEGER NOT NULL,
	reference_id TEXT, -- 关联的 usage_log_id 或 subscription_id
	notes TEXT,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_user_id ON ledger_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_created_at ON ledger_entries(created_at);

-- 系统设置
CREATE TABLE IF NOT EXISTS settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

-- 迁移记录（版本控制）
CREATE TABLE IF NOT EXISTS schema_migrations (
	version INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	applied_at TEXT NOT NULL
);

-- 初始化 schema_migrations 表项
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (1, '0001_init', CURRENT_TIMESTAMP);

-- 初始化默认设置
INSERT OR IGNORE INTO settings (key, value)
VALUES
	('registration_enabled', '1'),
	('require_email_verification', '1'),
	('default_group_id', 'default');
