/**
 * 第三方 OpenAI 兼容服务 / sub2api 客户端
 * 免登录与 sub2api 模式共用
 */

import { httpFetch } from "./http";

export interface ProviderModel {
	id: string;
	name: string;
	display_name: string;
	capabilities: Record<string, boolean>;
	rate_multiplier: number;
	input_price_per_m_tokens_micros: number;
	output_price_per_m_tokens_micros: number;
	per_request_price_micros: number | null;
}

export interface ProviderChatRequest {
	baseUrl: string;
	apiKey: string;
	model: string;
	messages: Array<{ role: string; content: string }>;
	signal?: AbortSignal;
}

function join(base: string, path: string): string {
	const b = base.replace(/\/+$/, "");
	const p = path.startsWith("/") ? path : `/${path}`;
	return `${b}${p}`;
}

function authHeaders(apiKey: string): HeadersInit {
	return {
		"content-type": "application/json",
		authorization: `Bearer ${apiKey}`,
	};
}

async function readError(res: Response): Promise<Error> {
	let message = `请求失败（${res.status}）`;
	try {
		const data = (await res.json()) as {
			error?: { message?: string } | string;
			message?: string;
		};
		message =
			(typeof data.error === "string" ? data.error : data.error?.message) ??
			data.message ??
			message;
	} catch {
		/* ignore */
	}
	return new Error(message);
}

/** 拉取 OpenAI 兼容 /v1/models，并归一化为界面模型结构 */
export async function listProviderModels(args: {
	baseUrl: string;
	apiKey: string;
}): Promise<ProviderModel[]> {
	const res = await httpFetch(join(args.baseUrl, "/v1/models"), {
		headers: authHeaders(args.apiKey),
	});
	if (!res.ok) throw await readError(res);
	const data = (await res.json()) as {
		data?: Array<{
			id: string;
			display_name?: string;
			capabilities?: Record<string, boolean>;
			owned_by?: string;
			pricing?: {
				input_per_m_tokens_micros?: number;
				output_per_m_tokens_micros?: number;
				per_request_micros?: number | null;
			};
		}>;
	};
	return (data.data ?? []).map((m) => ({
		id: m.id,
		name: m.id,
		display_name: m.display_name ?? m.id,
		capabilities: m.capabilities ?? inferCapabilities(m.id),
		rate_multiplier: 1,
		input_price_per_m_tokens_micros: m.pricing?.input_per_m_tokens_micros ?? 0,
		output_price_per_m_tokens_micros: m.pricing?.output_per_m_tokens_micros ?? 0,
		per_request_price_micros: m.pricing?.per_request_micros ?? null,
	}));
}

function inferCapabilities(id: string): Record<string, boolean> {
	const lower = id.toLowerCase();
	const image = /image|dall|flux|sd|seedream|imagen/.test(lower);
	const video = /video|veo|sora|kling|minimax|grok/.test(lower) && !/chat/.test(lower);
	return { chat: !image && !video, image, video };
}

/** 流式对话，逐段产出文本 */
export async function* streamProviderChat(
	req: ProviderChatRequest,
): AsyncGenerator<string> {
	const res = await httpFetch(join(req.baseUrl, "/v1/chat/completions"), {
		method: "POST",
		headers: authHeaders(req.apiKey),
		body: JSON.stringify({
			model: req.model,
			messages: req.messages,
			stream: true,
		}),
		signal: req.signal,
	});
	if (!res.ok) throw await readError(res);
	const reader = res.body?.getReader();
	if (!reader) throw new Error("响应流不可用");
	const decoder = new TextDecoder();
	let buffer = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const parts = buffer.split("\n\n");
		buffer = parts.pop() ?? "";
		for (const part of parts) {
			const line = part.split("\n").find((l) => l.startsWith("data:"));
			if (!line) continue;
			const payload = line.slice(5).trim();
			if (!payload || payload === "[DONE]") continue;
			try {
				const chunk = JSON.parse(payload) as {
					choices?: Array<{ delta?: { content?: string } }>;
				};
				const text = chunk.choices?.[0]?.delta?.content;
				if (text) yield text;
			} catch {
				/* 忽略非 JSON */
			}
		}
	}
}

export async function providerGenerateImage(args: {
	baseUrl: string;
	apiKey: string;
	model: string;
	prompt: string;
}): Promise<string[]> {
	const res = await httpFetch(join(args.baseUrl, "/v1/images/generations"), {
		method: "POST",
		headers: authHeaders(args.apiKey),
		body: JSON.stringify({ model: args.model, prompt: args.prompt, n: 1 }),
	});
	if (!res.ok) throw await readError(res);
	const data = (await res.json()) as {
		data?: Array<{ url?: string; b64_json?: string }>;
	};
	return (data.data ?? [])
		.map((d) =>
			d.url
				? d.url
				: d.b64_json
					? `data:image/png;base64,${d.b64_json}`
					: "",
		)
		.filter(Boolean);
}

/* ------------------------------ sub2api ------------------------------ */

export interface Sub2ApiSession {
	accessToken: string;
	refreshToken?: string;
	user?: { id?: string; email?: string; username?: string };
}

export interface Sub2ApiKey {
	id: string;
	name: string;
	key?: string;
	api_key?: string;
	status?: string;
	groupId?: string;
}

/** sub2api 登录：兼容 /api/v1/auth/login 与 /auth/login */
export async function sub2apiLogin(args: {
	baseUrl: string;
	email: string;
	password: string;
}): Promise<Sub2ApiSession> {
	const candidates = ["/api/v1/auth/login", "/auth/login"];
	let lastError: Error | null = null;
	for (const path of candidates) {
		try {
			const res = await httpFetch(join(args.baseUrl, path), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ email: args.email, password: args.password }),
			});
			if (!res.ok) {
				lastError = await readError(res);
				continue;
			}
			const data = (await res.json()) as {
				access_token?: string;
				refresh_token?: string;
				user?: Sub2ApiSession["user"];
				data?: {
					access_token?: string;
					refresh_token?: string;
					user?: Sub2ApiSession["user"];
				};
			};
			const payload = data.data ?? data;
			if (!payload.access_token) throw new Error("登录响应缺少 access_token");
			return {
				accessToken: payload.access_token,
				refreshToken: payload.refresh_token,
				user: payload.user,
			};
		} catch (err) {
			lastError = err instanceof Error ? err : new Error(String(err));
		}
	}
	throw lastError ?? new Error("sub2api 登录失败");
}

/** 列出用户密钥；兼容数组与分页信封 */
export async function sub2apiListKeys(args: {
	baseUrl: string;
	accessToken: string;
}): Promise<Sub2ApiKey[]> {
	const res = await httpFetch(join(args.baseUrl, "/api/v1/keys?page=1&page_size=100"), {
		headers: { authorization: `Bearer ${args.accessToken}` },
	});
	if (!res.ok) throw await readError(res);
	const data = (await res.json()) as
		| Sub2ApiKey[]
		| { data?: Sub2ApiKey[]; items?: Sub2ApiKey[]; keys?: Sub2ApiKey[] };
	const list = Array.isArray(data)
		? data
		: (data.data ?? data.items ?? data.keys ?? []);
	return list.map((k) => ({
		id: k.id,
		name: k.name ?? k.id,
		key: k.key ?? k.api_key,
		status: k.status,
		groupId: k.groupId,
	}));
}
