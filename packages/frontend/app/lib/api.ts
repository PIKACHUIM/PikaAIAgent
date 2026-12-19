/**
 * REST API 客户端（云端 Worker / 本地直连通用）
 */

import { httpFetch } from "./http";

const API_BASE_STORAGE_KEY = "sahayi-api-base";

function isTauriRuntime(): boolean {
	return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 桌面端内置云端：tauri:// 没有同源后端，必须有一个可用的默认地址 */
const BUILTIN_CLOUD_BASE = "https://aiwork.524228.xyz";

/**
 * 默认地址：
 * - 浏览器部署：同源（自定义域名部署不会被带去别的云端）
 * - Tauri 客户端：VITE_API_URL，未注入时回落到内置云端
 * - 开发模式：本地 Worker
 */
export function getDefaultApiBase(): string {
	const configured = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
	if (import.meta.env.DEV) return configured || "http://localhost:8787";
	if (isTauriRuntime()) return configured || BUILTIN_CLOUD_BASE;
	return "";
}

const DEFAULT_API_BASE = getDefaultApiBase();

function readStoredApiBase(): string | null {
	try {
		return localStorage.getItem(API_BASE_STORAGE_KEY);
	} catch {
		return null;
	}
}

function writeStoredApiBase(value: string | null): void {
	try {
		if (value) localStorage.setItem(API_BASE_STORAGE_KEY, value);
		else localStorage.removeItem(API_BASE_STORAGE_KEY);
	} catch {
		/* localStorage 不可用时仅当前会话生效 */
	}
}

/** 补全协议，避免用户只填域名导致请求失败 */
function normalizeApiBase(base: string): string {
	const trimmed = base.trim().replace(/\/+$/, "");
	if (!trimmed) return "";
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(:|\/|$)/i.test(trimmed);
	return `${isLocal ? "http" : "https"}://${trimmed}`;
}

let apiBase: string = readStoredApiBase() ?? DEFAULT_API_BASE;

/** 切换 Sahayi 云端地址（登录页 / 初始化页 / 连接设置可覆盖），传空则回落到默认地址 */
export function setApiBase(base: string | null | undefined): void {
	const next = normalizeApiBase(base ?? "");
	apiBase = next || DEFAULT_API_BASE;
	writeStoredApiBase(next || null);
}

export function getApiBase(): string {
	return apiBase;
}

/** 界面展示用地址：同源部署时显示当前站点 */
export function getDisplayApiBase(): string {
	return apiBase || (typeof window !== "undefined" ? window.location.origin : "");
}

export interface TokenState {
	access: string | null;
	refresh: string | null;
}

type TokenProvider = () => TokenState;
type TokenListener = (state: TokenState) => void;
type LogoutListener = () => void;

let tokenProvider: TokenProvider = () => ({ access: null, refresh: null });
let tokenListener: TokenListener = () => {};
let logoutListener: LogoutListener = () => {};

export function configureAuth(opts: {
	provider: TokenProvider;
	onTokens: TokenListener;
	onLogout: LogoutListener;
}): void {
	tokenProvider = opts.provider;
	tokenListener = opts.onTokens;
	logoutListener = opts.onLogout;
}

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		public details?: unknown,
	) {
		super(message);
		this.name = "ApiError";
	}
}

async function parseError(res: Response): Promise<ApiError> {
	let message = `请求失败（${res.status}）`;
	let code = "http_error";
	let details: unknown;
	try {
		const data = (await res.json()) as {
			error?: { code?: string; message?: string; details?: unknown };
		};
		if (data.error) {
			message = data.error.message ?? message;
			code = data.error.code ?? code;
			details = data.error.details;
		}
	} catch {
		/* ignore */
	}
	return new ApiError(res.status, code, message, details);
}

let refreshing: Promise<boolean> | null = null;

async function doRefresh(): Promise<boolean> {
	const { refresh } = tokenProvider();
	if (!refresh) return false;
	const res = await httpFetch(`${apiBase}/api/auth/refresh`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ refresh_token: refresh }),
	});
	if (!res.ok) return false;
	const data = (await res.json()) as {
		access_token: string;
		refresh_token: string;
	};
	tokenListener({ access: data.access_token, refresh: data.refresh_token });
	return true;
}

export async function request<T>(
	path: string,
	init: RequestInit = {},
	retry = true,
): Promise<T> {
	const { access } = tokenProvider();
	const headers = new Headers(init.headers);
	if (!(init.body instanceof FormData) && !headers.has("content-type")) {
		headers.set("content-type", "application/json");
	}
	if (access) headers.set("authorization", `Bearer ${access}`);

	const res = await httpFetch(`${apiBase}${path}`, { ...init, headers });

	if (res.status === 401 && retry) {
		refreshing ??= doRefresh().finally(() => {
			refreshing = null;
		});
		const ok = await refreshing;
		if (ok) return request<T>(path, init, false);
		logoutListener();
		throw await parseError(res);
	}
	if (!res.ok) throw await parseError(res);
	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

/** 原始 SSE 流式请求，返回 Response（由调用方解析） */
export async function streamPost(
	path: string,
	body: unknown,
	signal?: AbortSignal,
): Promise<Response> {
	const { access } = tokenProvider();
	const headers = new Headers({ "content-type": "application/json" });
	if (access) headers.set("authorization", `Bearer ${access}`);
	const res = await httpFetch(`${apiBase}${path}`, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
		signal,
	});
	if (res.status === 401) {
		refreshing ??= doRefresh().finally(() => {
			refreshing = null;
		});
		const ok = await refreshing;
		if (ok) return streamPost(path, body, signal);
		logoutListener();
	}
	if (!res.ok) throw await parseError(res);
	return res;
}

export const api = {
	// 首次部署初始化
	setupStatus: () =>
		request<{
			initialized: boolean;
			app_name: string;
			setup_token_required: boolean;
		}>("/api/setup/status"),
	setup: (data: {
		email: string;
		username: string;
		password: string;
		token?: string;
	}) =>
		request<TokenResponse>("/api/setup", {
			method: "POST",
			headers: data.token ? { "x-setup-token": data.token } : undefined,
			body: JSON.stringify({
				email: data.email,
				username: data.username,
				password: data.password,
			}),
		}),
	// 认证
	signup: (data: { email: string; username: string; password: string }) =>
		request<{ ok: boolean; user_id: string; need_verify: boolean }>(
			"/api/auth/signup",
			{ method: "POST", body: JSON.stringify(data) },
		),
	sendCode: (data: { email: string; type: "signup" | "signin" | "reset" }) =>
		request<{ ok: boolean; expires_in: number }>("/api/auth/send-code", {
			method: "POST",
			body: JSON.stringify(data),
		}),
	resetPassword: (data: { email: string; code: string; password: string }) =>
		request<{ ok: boolean }>("/api/auth/reset-password", {
			method: "POST",
			body: JSON.stringify(data),
		}),
	verify: (data: { email: string; code: string }) =>
		request<TokenResponse>("/api/auth/verify", {
			method: "POST",
			body: JSON.stringify(data),
		}),
	signin: (data: { email: string; password: string }) =>
		request<TokenResponse>("/api/auth/signin", {
			method: "POST",
			body: JSON.stringify(data),
		}),
	signinCode: (data: { email: string; code: string }) =>
		request<TokenResponse>("/api/auth/signin-code", {
			method: "POST",
			body: JSON.stringify(data),
		}),
	refresh: (refreshToken: string) =>
		request<TokenResponse>("/api/auth/refresh", {
			method: "POST",
			body: JSON.stringify({ refresh_token: refreshToken }),
		}),
	signout: (refreshToken?: string | null) =>
		request<{ ok: boolean }>("/api/auth/signout", {
			method: "POST",
			body: JSON.stringify({ refresh_token: refreshToken }),
		}),
	qrCreate: () =>
		request<{ content: string; expires_in: number }>("/api/auth/qr/create", {
			method: "POST",
			body: "{}",
		}),
	qrStatus: (content: string) =>
		request<{ status: string }>(
			`/api/auth/qr/status?content=${encodeURIComponent(content)}`,
		),
	qrConfirm: (content: string) =>
		request<{ ok: boolean }>("/api/auth/qr/confirm", {
			method: "POST",
			body: JSON.stringify({ content }),
		}),
	qrConsume: (content: string) =>
		request<TokenResponse>("/api/auth/qr/consume", {
			method: "POST",
			body: JSON.stringify({ content }),
		}),

	// 用户
	me: () => request<UserMeResponse>("/api/user/me"),
	updateMe: (data: {
		username?: string;
		avatar?: string;
		current_password?: string;
		new_password?: string;
	}) =>
		request<{ user: ApiUser }>("/api/user/me", {
			method: "PATCH",
			body: JSON.stringify(data),
		}),
	usage: (days = 30) => request<UsageResponse>(`/api/user/usage?days=${days}`),
	ledger: (limit = 50, offset = 0) =>
		request<{ entries: ApiLedgerEntry[] }>(
			`/api/user/ledger?limit=${limit}&offset=${offset}`,
		),
	subscriptions: () =>
		request<{ subscriptions: ApiSubscription[]; plans: ApiPlan[] }>(
			"/api/user/subscriptions",
		),
	redeem: (code: string) =>
		request<{ ok: boolean; user: ApiUser | null }>("/api/user/redeem", {
			method: "POST",
			body: JSON.stringify({ code }),
		}),
	models: () =>
		request<{ models: ApiModel[]; rate_multiplier: number }>("/api/user/models"),
	listApiKeys: () =>
		request<{ keys: ApiKeyRow[] }>("/api/user/api-keys"),
	createApiKey: (data: { name?: string; quota_micros?: number; expires_in_days?: number }) =>
		request<{ id: string; name: string; key: string; prefix: string }>(
			"/api/user/api-keys",
			{ method: "POST", body: JSON.stringify(data) },
		),
	deleteApiKey: (id: string) =>
		request<{ ok: boolean }>(`/api/user/api-keys/${id}`, { method: "DELETE" }),

	// 会话
	listConversations: (limit = 50, offset = 0) =>
		request<{ conversations: ApiConversation[]; total: number }>(
			`/api/chat/conversations?limit=${limit}&offset=${offset}`,
		),
	createConversation: (title?: string) =>
		request<{ conversation: ApiConversation }>("/api/chat/conversations", {
			method: "POST",
			body: JSON.stringify({ title }),
		}),
	getConversation: (id: string) =>
		request<{ conversation: ApiConversation; messages: ApiMessage[] }>(
			`/api/chat/conversations/${id}`,
		),
	patchConversation: (id: string, data: { title?: string; starred?: boolean }) =>
		request<{ conversation: ApiConversation }>(`/api/chat/conversations/${id}`, {
			method: "PATCH",
			body: JSON.stringify(data),
		}),
	deleteConversation: (id: string) =>
		request<{ ok: boolean }>(`/api/chat/conversations/${id}`, { method: "DELETE" }),
	deleteMessage: (id: string) =>
		request<{ ok: boolean }>(`/api/chat/messages/${id}`, { method: "DELETE" }),

	// 文件
	upload: async (file: File, fileName?: string, mimeType?: string) => {
		const form = new FormData();
		form.append("file", file, fileName ?? file.name);
		return request<ApiFile>("/api/files/upload", { method: "POST", body: form });
	},
	uploadBlob: async (blob: Blob, fileName: string, mimeType: string) => {
		const form = new FormData();
		form.append("file", new Blob([blob], { type: mimeType }), fileName);
		return request<ApiFile>("/api/files/upload", { method: "POST", body: form });
	},

	// 生成
	generateImage: (data: { model: string; prompt: string; n?: number; size?: string }) =>
		request<{ created: number; data: Array<{ url: string }> }>(
			"/v1/images/generations",
			{ method: "POST", body: JSON.stringify(data) },
		),

	// 媒体
	media: {
		images: (data: { model: string; prompt: string; n?: number; size?: string }) =>
			request<{ urls: string[]; cost_micros: number }>("/api/media/images", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		videos: (data: {
			model: string;
			prompt: string;
			duration?: number;
			aspect_ratio?: string;
		}) =>
			request<{ job: MediaJobRow }>("/api/media/videos", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		jobs: (limit = 30) =>
			request<{ jobs: MediaJobRow[] }>(`/api/media/jobs?limit=${limit}`),
		job: (id: string) => request<{ job: MediaJobRow }>(`/api/media/jobs/${id}`),
		library: (limit = 60) =>
			request<{ items: MediaFileRow[] }>(`/api/media/library?limit=${limit}`),
	},

	// 技能 / 规则 / MCP
	skills: {
		list: () => request<{ skills: SkillRow[] }>("/api/skills"),
		create: (data: { name: string; description?: string; content: string; global?: boolean }) =>
			request<{ skill: SkillRow }>("/api/skills", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ skill: SkillRow }>(`/api/skills/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/skills/${id}`, { method: "DELETE" }),
		hub: (q = "") =>
			request<{ entries: HubEntry[]; configured: boolean; error?: string }>(
				`/api/skills/hub?q=${encodeURIComponent(q)}`,
			),
		install: (data: { id?: string; url?: string; name?: string }) =>
			request<{ skill: SkillRow }>("/api/skills/hub/install", {
				method: "POST",
				body: JSON.stringify(data),
			}),
	},
	rules: {
		list: () => request<{ rules: RuleRow[] }>("/api/skills/rules/all"),
		create: (data: { name: string; content: string; global?: boolean }) =>
			request<{ rule: RuleRow }>("/api/skills/rules", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ rule: RuleRow }>(`/api/skills/rules/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/skills/rules/${id}`, { method: "DELETE" }),
	},
	mcp: {
		list: () => request<{ servers: McpRow[] }>("/api/skills/mcp/all"),
		create: (data: {
			name: string;
			url: string;
			transport?: string;
			headers?: Record<string, string>;
			global?: boolean;
		}) =>
			request<{ server: McpRow }>("/api/skills/mcp", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ server: McpRow }>(`/api/skills/mcp/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/skills/mcp/${id}`, { method: "DELETE" }),
		tools: (id: string) =>
			request<{ tools: Array<{ name: string; description?: string }>; status: string; error?: string }>(
				`/api/skills/mcp/${id}/tools`,
				{ method: "POST", body: "{}" },
			),
	},

	// 工作空间
	workspaces: {
		list: () => request<{ workspaces: WorkspaceRow[] }>("/api/workspaces"),
		create: (data: { name: string; description?: string }) =>
			request<{ workspace: WorkspaceRow }>("/api/workspaces", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/workspaces/${id}`, { method: "DELETE" }),
		detail: (id: string) =>
			request<{ workspace: WorkspaceRow; files: WorkspaceFileRow[] }>(
				`/api/workspaces/${id}`,
			),
		upload: async (id: string, files: File[], path = "") => {
			const form = new FormData();
			if (path) form.append("path", path);
			for (const f of files) form.append("file", f, f.name);
			return request<{ ok: boolean; count: number }>(`/api/workspaces/${id}/files`, {
				method: "POST",
				body: form,
			});
		},
		importZip: async (id: string, file: File, prefix = "") => {
			const form = new FormData();
			form.append("file", file, file.name);
			if (prefix) form.append("prefix", prefix);
			return request<{ ok: boolean; count: number }>(
				`/api/workspaces/${id}/import/zip`,
				{ method: "POST", body: form },
			);
		},
		importGit: (id: string, url: string, branch: string) =>
			request<{ ok: boolean; count: number; branch: string }>(
				`/api/workspaces/${id}/import/git`,
				{ method: "POST", body: JSON.stringify({ url, branch }) },
			),
		removeFile: (id: string, path: string) =>
			request<{ ok: boolean }>(
				`/api/workspaces/${id}/file?path=${encodeURIComponent(path)}`,
				{ method: "DELETE" },
			),
		download: async (id: string, path: string) => {
			const { access } = tokenProvider();
			const res = await httpFetch(
				`${getApiBase()}/api/workspaces/${id}/file?path=${encodeURIComponent(path)}`,
				{ headers: access ? { authorization: `Bearer ${access}` } : {} },
			);
			if (!res.ok) throw await parseError(res);
			return res.blob();
		},
	},

	// 工作台
	notes: {
		list: () => request<{ notes: NoteRow[] }>("/api/notes"),
		create: (data: { title?: string; content?: string }) =>
			request<{ note: NoteRow }>("/api/notes", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: { title?: string; content?: string }) =>
			request<{ note: NoteRow }>(`/api/notes/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/notes/${id}`, { method: "DELETE" }),
	},
	projects: {
		list: () => request<{ projects: ProjectRow[] }>("/api/projects"),
		create: (data: { name: string; description?: string }) =>
			request<{ project: ProjectRow }>("/api/projects", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ project: ProjectRow }>(`/api/projects/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
	},
	tasks: {
		list: () => request<{ tasks: TaskRow[] }>("/api/tasks"),
		create: (data: { title: string; notes?: string; priority?: number; due_at?: string }) =>
			request<{ task: TaskRow }>("/api/tasks", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ task: TaskRow }>(`/api/tasks/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/tasks/${id}`, { method: "DELETE" }),
	},
	memories: {
		list: () => request<{ memories: MemoryRow[] }>("/api/memories"),
		upsert: (data: { key: string; content: string }) =>
			request<{
				memory: MemoryRow;
				conflict: { previous: string; previous_updated_at: string } | null;
			}>("/api/memories", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		versions: (id: string) =>
			request<{ versions: MemoryVersionRow[] }>(`/api/memories/${id}/versions`),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/memories/${id}`, { method: "DELETE" }),
	},
	automations: {
		list: () => request<{ automations: AutomationRow[] }>("/api/automations"),
		create: (data: { name: string; prompt: string; schedule_cron?: string }) =>
			request<{ automation: AutomationRow }>("/api/automations", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		update: (id: string, data: Record<string, unknown>) =>
			request<{ automation: AutomationRow }>(`/api/automations/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		remove: (id: string) =>
			request<{ ok: boolean }>(`/api/automations/${id}`, { method: "DELETE" }),
	},

	// Agent 团队
	agents: {
		teams: () =>
			request<{ teams: AgentTeamRow[]; default_roles: TeamRole[] }>("/api/agents/teams"),
		createTeam: (data: { name: string; description?: string; roles?: TeamRole[] }) =>
			request<{ team: AgentTeamRow }>("/api/agents/teams", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		updateTeam: (id: string, data: Record<string, unknown>) =>
			request<{ team: AgentTeamRow }>(`/api/agents/teams/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		removeTeam: (id: string) =>
			request<{ ok: boolean }>(`/api/agents/teams/${id}`, { method: "DELETE" }),
		plan: (id: string, data: { goal: string; model: string }) =>
			request<{
				tasks: Array<{ role: string; task: string }>;
				fallback?: boolean;
				cost_micros?: number;
			}>(`/api/agents/teams/${id}/plan`, {
				method: "POST",
				body: JSON.stringify(data),
			}),
		run: (
			id: string,
			data: {
				goal: string;
				model: string;
				plan?: Array<{ role: string; task: string }>;
				async?: boolean;
			},
		) =>
			request<{ run: AgentRunRow }>(`/api/agents/teams/${id}/run`, {
				method: "POST",
				body: JSON.stringify(data),
			}),
		runs: () => request<{ runs: AgentRunRow[] }>("/api/agents/runs"),
		runDetail: (id: string) => request<{ run: AgentRunRow }>(`/api/agents/runs/${id}`),
		cancelRun: (id: string) =>
			request<{ run: AgentRunRow }>(`/api/agents/runs/${id}/cancel`, {
				method: "POST",
			}),
	},

	// 支付 / 充值
	payments: {
		plans: () => request<{ plans: ApiPlan[] }>("/api/payments/plans"),
		config: () =>
			request<{
				providers: { manual: boolean; nowpayments: boolean; zpay: boolean };
				order_prefix: string;
			}>("/api/payments/config"),
		createOrder: (data: { plan_id?: string; amount_micros?: number; provider?: string }) =>
			request<{ order: PaymentOrderRow }>("/api/payments/orders", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		orders: () => request<{ orders: PaymentOrderRow[] }>("/api/payments/orders"),
		adminOrders: () => request<{ orders: PaymentOrderRow[] }>("/api/payments/admin/orders"),
		markPaid: (id: string) =>
			request<{ order: PaymentOrderRow }>(`/api/payments/admin/orders/${id}/paid`, {
				method: "POST",
				body: "{}",
			}),
	},

	// 管理端
	admin: {
		stats: () => request<AdminStats>("/api/admin/stats"),
		users: (params: Record<string, string> = {}) =>
			request<{ users: ApiUser[] }>(
				`/api/admin/users?${new URLSearchParams(params).toString()}`,
			),
		patchUser: (id: string, data: Record<string, unknown>) =>
			request<{ user: ApiUser }>(`/api/admin/users/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		adjustBalance: (id: string, amount_micros: number, notes?: string) =>
			request<{ user: ApiUser }>(`/api/admin/users/${id}/adjust-balance`, {
				method: "POST",
				body: JSON.stringify({ amount_micros, notes }),
			}),
		channels: () => request<{ channels: ApiChannel[] }>("/api/admin/channels"),
		createChannel: (data: Record<string, unknown>) =>
			request<{ channel: ApiChannel }>("/api/admin/channels", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		patchChannel: (id: string, data: Record<string, unknown>) =>
			request<{ channel: ApiChannel }>(`/api/admin/channels/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		deleteChannel: (id: string) =>
			request<{ ok: boolean }>(`/api/admin/channels/${id}`, { method: "DELETE" }),
		testChannel: (id: string) =>
			request<{ ok: boolean; status?: number; latency_ms: number; error?: string }>(
				`/api/admin/channels/${id}/test`,
				{ method: "POST", body: "{}" },
			),
		models: () => request<{ models: ApiAdminModel[] }>("/api/admin/models"),
		createModel: (data: Record<string, unknown>) =>
			request<{ model: ApiAdminModel }>("/api/admin/models", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		patchModel: (id: string, data: Record<string, unknown>) =>
			request<{ model: ApiAdminModel }>(`/api/admin/models/${id}`, {
				method: "PATCH",
				body: JSON.stringify(data),
			}),
		deleteModel: (id: string) =>
			request<{ ok: boolean }>(`/api/admin/models/${id}`, { method: "DELETE" }),
		groups: () => request<{ groups: ApiGroup[] }>("/api/admin/groups"),
		upsertGroup: (data: Record<string, unknown>) =>
			request<{ group: ApiGroup }>("/api/admin/groups", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		deleteGroup: (id: string) =>
			request<{ ok: boolean }>(`/api/admin/groups/${id}`, { method: "DELETE" }),
		plans: () => request<{ plans: ApiPlan[] }>("/api/admin/plans"),
		createPlan: (data: Record<string, unknown>) =>
			request<{ plan: ApiPlan }>("/api/admin/plans", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		deletePlan: (id: string) =>
			request<{ ok: boolean }>(`/api/admin/plans/${id}`, { method: "DELETE" }),
		redeemCodes: () => request<{ codes: ApiRedeemCode[] }>("/api/admin/redeem-codes"),
		createRedeemCodes: (data: Record<string, unknown>) =>
			request<{ codes: string[] }>("/api/admin/redeem-codes", {
				method: "POST",
				body: JSON.stringify(data),
			}),
		usage: (limit = 100, offset = 0) =>
			request<{ logs: ApiUsageLog[] }>(
				`/api/admin/usage?limit=${limit}&offset=${offset}`,
			),
		settings: () => request<{ settings: Record<string, string> }>("/api/admin/settings"),
		saveSettings: (data: Record<string, string>) =>
			request<{ ok: boolean }>("/api/admin/settings", {
				method: "PUT",
				body: JSON.stringify(data),
			}),
	},
};

/* ------------------------------ 类型定义 ------------------------------ */

export interface TokenResponse {
	access_token: string;
	refresh_token: string;
	token_type: string;
	expires_in: number;
	user: ApiUser;
}

export interface ApiUser {
	id: string;
	email: string;
	username: string;
	avatar: string;
	role: "user" | "admin";
	status: "active" | "suspended" | "banned";
	group_id: string | null;
	balance_micros: number;
	email_verified: boolean;
	created_at: string;
}

export interface UserMeResponse {
	user: ApiUser;
	rate_multiplier: number;
	subscriptions: Array<{
		id: string;
		plan_id: string;
		expires_at: string;
		remaining_quota_micros: number;
	}>;
}

export interface ApiConversation {
	id: string;
	user_id: string;
	title: string;
	starred: number;
	created_at: string;
	updated_at: string;
}

export interface ApiMessage {
	id: string;
	user_id: string;
	conversation_id: string;
	role: string;
	message: string;
	model: string | null;
	usage: string | null;
	files: string | null;
	generated_image_urls: string | null;
	search_results: string | null;
	created_at: string;
	updated_at: string;
}

export interface ApiFile {
	id: string;
	url: string;
	file_name: string;
	mime_type: string;
	size: number;
}

export interface ApiModel {
	id: string;
	name: string;
	display_name: string;
	capabilities: Record<string, boolean>;
	rate_multiplier: number;
	input_price_per_m_tokens_micros: number;
	output_price_per_m_tokens_micros: number;
	per_request_price_micros: number | null;
}

export interface ApiAdminModel {
	id: string;
	name: string;
	display_name: string;
	channel_id: string;
	capabilities: string;
	input_price_per_m_tokens: number;
	output_price_per_m_tokens: number;
	per_request_price: number | null;
	enabled: number;
}

export interface ApiChannel {
	id: string;
	name: string;
	type: string;
	base_url: string;
	weight: number;
	status: string;
	supported_models: string;
	error_message: string | null;
	tested_at: string | null;
}

export interface ApiGroup {
	id: string;
	name: string;
	rate_multiplier: number;
	available_models: string | null;
}

export interface ApiPlan {
	id: string;
	name: string;
	price_micros: number;
	period_days: number;
	included_quota_micros: number;
	available_models: string | null;
	available_groups: string | null;
}

export interface ApiRedeemCode {
	id: string;
	code: string;
	code_type: string;
	value_micros: number | null;
	plan_id: string | null;
	max_uses: number | null;
	uses: number;
	status: string;
	expires_at: string | null;
}

export interface ApiUsageLog {
	id: string;
	user_id: string;
	model: string;
	request_tokens: number;
	response_tokens: number;
	cost_micros: number;
	status: string;
	created_at: string;
}

export interface ApiKeyRow {
	id: string;
	name: string;
	prefix: string;
	status: string;
	quota_micros: number | null;
	expires_at: string | null;
	last_used_at: string | null;
	created_at: string;
}

export interface ApiLedgerEntry {
	id: string;
	entry_type: string;
	amount_micros: number;
	balance_before_micros: number;
	balance_after_micros: number;
	notes: string | null;
	created_at: string;
}

export interface ApiSubscription {
	id: string;
	plan_id: string;
	started_at: string;
	expires_at: string;
	remaining_quota_micros: number;
}

export interface UsageResponse {
	summary: {
		total_cost_micros: number;
		total_request_tokens: number;
		total_response_tokens: number;
		requests: number;
	};
	logs: ApiUsageLog[];
}

export interface AdminStats {
	counts: {
		users: number;
		admins: number;
		active_users: number;
		models: number;
		enabled_models: number;
		channels: number;
		active_channels: number;
		api_keys: number;
		active_subscriptions: number;
	};
	total_balance_micros: number;
	usage: { total_cost_micros: number; requests: number; since: string };
}

export interface MediaJobRow {
	id: string;
	kind: "image" | "video";
	provider: string;
	model: string;
	prompt: string;
	status: "queued" | "running" | "succeeded" | "failed";
	result_url: string | null;
	error_message: string | null;
	cost_micros: number;
	created_at: string;
}

export interface MediaFileRow {
	id: string;
	url: string;
	file_name: string;
	mime_type: string;
	size: number;
	created_at: string;
}

export interface SkillRow {
	id: string;
	owner_id: string | null;
	name: string;
	description: string;
	content: string;
	source: string;
	enabled: number;
	created_at: string;
}

export interface RuleRow {
	id: string;
	owner_id: string | null;
	name: string;
	content: string;
	enabled: number;
	created_at: string;
}

export interface McpRow {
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
}

export interface HubEntry {
	id: string;
	name: string;
	description?: string;
	url: string;
	author?: string;
	tags?: string[];
}

export interface WorkspaceRow {
	id: string;
	name: string;
	description: string;
	created_at: string;
	updated_at: string;
}

export interface WorkspaceFileRow {
	id: string;
	workspace_id: string;
	path: string;
	size: number;
	mime_type: string;
	created_at: string;
}

export interface NoteRow {
	id: string;
	title: string;
	content: string;
	created_at: string;
	updated_at: string;
}

export interface ProjectRow {
	id: string;
	user_id: string;
	name: string;
	description: string;
	status: string;
	created_at: string;
	updated_at: string;
}

export interface TaskRow {
	id: string;
	title: string;
	notes: string;
	status: "todo" | "doing" | "done";
	priority: number;
	due_at: string | null;
	created_at: string;
}

export interface MemoryRow {
	id: string;
	key: string;
	content: string;
	updated_at: string;
}

export interface MemoryVersionRow {
	id: string;
	memory_id: string;
	user_id: string;
	key: string;
	content: string;
	created_at: string;
}

export interface AutomationRow {
	id: string;
	name: string;
	prompt: string;
	schedule_cron: string;
	enabled: number;
	last_run_at: string | null;
	created_at: string;
}

export interface TeamRole {
	name: string;
	prompt: string;
}

export interface AgentTeamRow {
	id: string;
	user_id: string;
	name: string;
	description: string | null;
	roles: string;
	created_at: string;
	updated_at: string;
}

export type AgentStepStatus =
	| "pending"
	| "running"
	| "succeeded"
	| "failed"
	| "canceled";

export interface AgentPlanStep {
	id?: string;
	role: string;
	task: string;
	status?: AgentStepStatus;
	output?: string;
	error?: string | null;
}

export interface AgentRunRow {
	id: string;
	team_id: string;
	user_id: string;
	goal: string;
	model: string;
	status: "pending" | "running" | "succeeded" | "failed" | "canceled";
	plan: string | null;
	result: string | null;
	error_message: string | null;
	cost_micros: number;
	created_at: string;
	updated_at: string;
}

export interface PaymentOrderRow {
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
