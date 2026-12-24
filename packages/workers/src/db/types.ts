/**
 * 数据库表类型定义 —— 与 migrations/0001_init.sql 严格对应
 * D1(SQLite) 与 PostgreSQL 共用
 */

export interface User {
	id: string;
	email: string;
	username: string;
	password: string;
	avatar: string | null;
	email_verified_at: string | null;
	role: "user" | "admin";
	status: "active" | "suspended" | "banned";
	group_id: string | null;
	balance_micros: number;
	created_at: string;
	updated_at: string;
}

export interface Conversation {
	id: string;
	user_id: string;
	workspace_id?: string | null;
	title: string;
	starred: number;
	created_at: string;
	updated_at: string;
}

export interface Message {
	id: string;
	user_id: string;
	conversation_id: string;
	role: "user" | "assistant";
	message: string;
	model: string | null;
	usage: string | null;
	files: string | null;
	generated_image_urls: string | null;
	search_results: string | null;
	created_at: string;
	updated_at: string;
}

export interface FileRow {
	id: string;
	url: string;
	mime_type: string;
	file_name: string;
	size: number;
	user_id: string;
	created_at: string;
	updated_at: string;
}

export interface RefreshToken {
	id: string;
	user_id: string;
	token: string;
	expires_at: string;
	device_info: string | null;
	created_at: string;
	updated_at: string;
}

export interface VerificationCode {
	id: string;
	code: string;
	type: "signup" | "signin" | "reset";
	email: string;
	expires_at: string;
	used_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface QrCodeLogin {
	id: string;
	status: "PENDING" | "SCANNED" | "CONFIRMED" | "EXPIRED" | "CANCELLED";
	user_id: string | null;
	content: string;
	expires_at: string;
	scanned_at: string | null;
	confirmed_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface Channel {
	id: string;
	name: string;
	type: string;
	base_url: string;
	api_key_encrypted: string;
	weight: number;
	status: "active" | "paused" | "error";
	supported_models: string;
	error_message: string | null;
	tested_at: string | null;
	cooldown_until: string | null;
	created_at: string;
	updated_at: string;
}

export interface Model {
	id: string;
	name: string;
	display_name: string;
	capabilities: string;
	channel_id: string;
	input_price_per_m_tokens: number;
	output_price_per_m_tokens: number;
	per_request_price: number | null;
	enabled: number;
	created_at: string;
	updated_at: string;
}

export interface Group {
	id: string;
	name: string;
	rate_multiplier: number;
	available_models: string | null;
	created_at: string;
	updated_at: string;
}

export interface ApiKey {
	id: string;
	user_id: string;
	key_prefix: string;
	key_hash: string;
	name: string;
	quota_micros: number | null;
	expires_at: string | null;
	status: "active" | "revoked";
	last_used_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface Plan {
	id: string;
	name: string;
	price_micros: number;
	period_days: number;
	included_quota_micros: number;
	available_models: string | null;
	available_groups: string | null;
	created_at: string;
	updated_at: string;
}

export interface Subscription {
	id: string;
	user_id: string;
	plan_id: string;
	started_at: string;
	expires_at: string;
	remaining_quota_micros: number;
	created_at: string;
	updated_at: string;
}

export interface RedeemCode {
	id: string;
	code: string;
	code_type: "quota" | "plan";
	value_micros: number | null;
	plan_id: string | null;
	max_uses: number | null;
	uses: number;
	status: "active" | "expired" | "disabled";
	expires_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface UsageLog {
	id: string;
	user_id: string;
	api_key_id: string | null;
	model: string;
	channel_id: string;
	request_tokens: number;
	response_tokens: number;
	cost_micros: number;
	status: "success" | "rate_limited" | "error";
	error_message: string | null;
	request_duration_ms: number | null;
	created_at: string;
}

export interface LedgerEntry {
	id: string;
	user_id: string;
	entry_type: "purchase" | "usage" | "refund" | "manual_adjust";
	amount_micros: number;
	balance_before_micros: number;
	balance_after_micros: number;
	reference_id: string | null;
	notes: string | null;
	created_at: string;
}

export interface MediaJob {
	id: string;
	user_id: string;
	kind: "image" | "video";
	provider: string;
	model: string;
	prompt: string;
	params: string | null;
	status: "queued" | "running" | "succeeded" | "failed";
	provider_task_id: string | null;
	result_url: string | null;
	error_message: string | null;
	cost_micros: number;
	created_at: string;
	updated_at: string;
}

export interface Skill {
	id: string;
	owner_id: string | null;
	name: string;
	description: string;
	content: string;
	source: string;
	enabled: number;
	created_at: string;
	updated_at: string;
}

export interface Rule {
	id: string;
	owner_id: string | null;
	name: string;
	content: string;
	enabled: number;
	created_at: string;
	updated_at: string;
}

export interface McpServer {
	id: string;
	owner_id: string | null;
	name: string;
	url: string;
	transport: string;
	headers: string | null;
	enabled: number;
	last_status: string | null;
	last_checked_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface Workspace {
	id: string;
	user_id: string;
	name: string;
	description: string;
	created_at: string;
	updated_at: string;
}

export interface WorkspaceFile {
	id: string;
	workspace_id: string;
	path: string;
	size: number;
	mime_type: string;
	storage_key: string;
	created_at: string;
}

export interface Note {
	id: string;
	user_id: string;
	title: string;
	content: string;
	created_at: string;
	updated_at: string;
}

export interface Project {
	id: string;
	user_id: string;
	name: string;
	description: string;
	status: string;
	created_at: string;
	updated_at: string;
}

export interface Task {
	id: string;
	user_id: string;
	title: string;
	notes: string;
	status: "todo" | "doing" | "done";
	priority: number;
	due_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface MemoryVersion {
	id: string;
	memory_id: string;
	user_id: string;
	key: string;
	content: string;
	created_at: string;
}

export interface Memory {
	id: string;
	user_id: string;
	key: string;
	content: string;
	created_at: string;
	updated_at: string;
}

export interface Automation {
	id: string;
	user_id: string;
	name: string;
	prompt: string;
	schedule_cron: string;
	enabled: number;
	last_run_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface AgentTeam {
	id: string;
	user_id: string;
	name: string;
	description: string;
	roles: string;
	created_at: string;
	updated_at: string;
}

export interface AgentRun {
	id: string;
	team_id: string;
	user_id: string;
	goal: string;
	model: string;
	status: "running" | "succeeded" | "failed" | "canceled";
	plan: string | null;
	result: string | null;
	error_message: string | null;
	cost_micros: number;
	created_at: string;
	updated_at: string;
}

export interface PaymentOrder {
	id: string;
	user_id: string;
	provider: string;
	amount_micros: number;
	currency: string;
	status: "pending" | "paid" | "expired" | "failed";
	external_id: string | null;
	pay_url: string | null;
	plan_id: string | null;
	payload: string | null;
	paid_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface Setting {
	key: string;
	value: string;
}

export interface SchemaMigration {
	version: number;
	name: string;
	applied_at: string;
}

export interface RemotePairing {
	user_id: string;
	code_hash: string;
	expires_at: string;
}

export interface RemoteDevice {
	id: string;
	user_id: string;
	name: string;
	platform: "windows" | "macos" | "linux" | "android" | "ios";
	pairing_hash: string;
	token_hash: string;
	created_at: string;
	last_seen_at: string | null;
	revoked_at: string | null;
}

export interface BudgetLimit {
	id: string;
	scope: "organization" | "user" | "api_key" | "api_key_model" | "model" | "workspace" | "session";
	subject_id: string;
	model: string | null;
	limit_micros: number | null;
	max_request_micros: number | null;
	max_requests: number | null;
	max_tokens: number | null;
	max_concurrency: number | null;
	window_seconds: number | null;
	rate_multiplier: number;
	allowed_models: string | null;
	allowed_providers: string | null;
	revision: string;
	updated_by: string;
	updated_at: string;
}

export interface BudgetUsage {
	request_id: string;
	lease: string;
	user_id: string;
	api_key_id: string | null;
	model: string;
	workspace_id: string | null;
	session_id: string | null;
	cost_micros: number;
	tokens: number;
	at_ms: number;
	expires_ms: number | null;
	allowed: number;
	funded: number;
	valid_context: number;
}

export interface Database {
	budget_limits: BudgetLimit;
	budget_usage: BudgetUsage;
	gateway_claims: { id: string; owner: string; expires_at: string };
	remote_pairings: RemotePairing;
	remote_devices: RemoteDevice;
	remote_recent_sessions: { user_id: string; device_id: string; workspace_id: string; runtime_id: string; session_id: string };
	users: User;
	conversations: Conversation;
	messages: Message;
	files: FileRow;
	refresh_tokens: RefreshToken;
	verification_codes: VerificationCode;
	qr_code_logins: QrCodeLogin;
	channels: Channel;
	models: Model;
	groups: Group;
	api_keys: ApiKey;
	plans: Plan;
	subscriptions: Subscription;
	redeem_codes: RedeemCode;
	usage_logs: UsageLog;
	ledger_entries: LedgerEntry;
	settings: Setting;
	media_jobs: MediaJob;
	skills: Skill;
	rules: Rule;
	mcp_servers: McpServer;
	workspaces: Workspace;
	workspace_files: WorkspaceFile;
	notes: Note;
	projects: Project;
	tasks: Task;
	memories: Memory;
	memory_versions: MemoryVersion;
	automations: Automation;
	agent_teams: AgentTeam;
	agent_runs: AgentRun;
	payment_orders: PaymentOrder;
	schema_migrations: SchemaMigration;
}
