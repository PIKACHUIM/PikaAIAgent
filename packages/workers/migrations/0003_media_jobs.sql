-- 媒体异步任务（视频/图片）
CREATE TABLE IF NOT EXISTS media_jobs (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	kind TEXT NOT NULL, -- 'image' | 'video'
	provider TEXT NOT NULL, -- 'minimax' | 'xai' | 'openai'
	model TEXT NOT NULL,
	prompt TEXT NOT NULL,
	params TEXT, -- JSON
	status TEXT NOT NULL DEFAULT 'queued', -- queued | running | succeeded | failed
	provider_task_id TEXT,
	result_url TEXT,
	error_message TEXT,
	cost_micros INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_jobs_user_id ON media_jobs(user_id);
CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_jobs(status);
