/**
 * 上游渠道解析与调用（OpenAI 兼容协议）
 */

import type { AppEnv } from "../env";
import type { Channel, Model } from "../db/types";
import { repo } from "../middleware/auth";
import { decryptSecret } from "../lib/crypto";
import { ApiError, notFound } from "../lib/api-error";

export interface ResolvedUpstream {
	channel: Channel;
	model: Model;
	apiKey: string;
	baseUrl: string;
}

function joinUrl(base: string, path: string): string {
	const b = base.replace(/\/+$/, "");
	const p = path.startsWith("/") ? path : `/${path}`;
	return `${b}${p}`;
}

/** 根据模型名解析可用渠道（优先 model.channel_id，否则匹配 supported_models） */
export async function resolveUpstream(
	env: AppEnv,
	modelName: string,
): Promise<ResolvedUpstream> {
	const r = repo(env);
	const model = await r.models.findByName(modelName);
	if (!model) throw notFound(`模型 ${modelName} 不存在`);
	if (!model.enabled) throw new ApiError(403, "model_disabled", `模型 ${modelName} 已停用`);

	const candidates = await listCandidates(env, modelName);
	if (candidates.length === 0) {
		throw new ApiError(503, "no_channel", `模型 ${modelName} 暂无可用的上游渠道`);
	}
	const apiKey = await decryptSecret(candidates[0].channel.api_key_encrypted, env.ENCRYPTION_KEY);
	return { ...candidates[0], apiKey };
}

/** 可用渠道候选（过滤冷却中的渠道，model 专属渠道优先） */
export async function listCandidates(
	env: AppEnv,
	modelName: string,
): Promise<Array<{ channel: Channel; model: Model; baseUrl: string }>> {
	const r = repo(env);
	const model = await r.models.findByName(modelName);
	if (!model) throw notFound(`模型 ${modelName} 不存在`);
	if (!model.enabled) throw new ApiError(403, "model_disabled", `模型 ${modelName} 已停用`);

	const nowIso = new Date().toISOString();
	const channels = (await r.channels.listActive()).filter(
		(ch) => !ch.cooldown_until || ch.cooldown_until < nowIso,
	);
	const matched = channels.filter((ch) => {
		if (ch.id === model.channel_id) return true;
		try {
			const supported = JSON.parse(ch.supported_models) as string[];
			return Array.isArray(supported) && supported.includes(modelName);
		} catch {
			return false;
		}
	});
	return matched
		.sort((a, b) => (a.id === model.channel_id ? -1 : b.id === model.channel_id ? 1 : 0))
		.map((channel) => ({ channel, model, baseUrl: channel.base_url }));
}

/** 上游限流/故障时把渠道冷却一段时间 */
export async function markChannelCooldown(
	env: AppEnv,
	channelId: string,
	seconds = 60,
): Promise<void> {
	const until = new Date(Date.now() + seconds * 1000).toISOString();
	await repo(env).channels.setCooldown(channelId, until);
}

export interface UpstreamCallOptions {
	baseUrl: string;
	apiKey: string;
	path: string;
	body: unknown;
	signal?: AbortSignal;
	extraHeaders?: Record<string, string>;
}

export interface UpstreamAttempt {
	channel: Channel;
	model: Model;
	baseUrl: string;
	apiKey: string;
}

/** 解析全部可用渠道并解密 Key（按优先级排序） */
export async function resolveAttempts(
	env: AppEnv,
	modelName: string,
): Promise<UpstreamAttempt[]> {
	const candidates = await listCandidates(env, modelName);
	return Promise.all(
		candidates.map(async (c) => ({
			...c,
			apiKey: await decryptSecret(c.channel.api_key_encrypted, env.ENCRYPTION_KEY),
		})),
	);
}

const RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/** 按候选渠道依次重试；限流/故障渠道进入冷却 */
export async function callUpstreamWithFailover(
	env: AppEnv,
	modelName: string,
	opts: Omit<UpstreamCallOptions, "baseUrl" | "apiKey"> & { allowedChannelIds?: readonly string[] },
): Promise<{ res: Response; attempt: UpstreamAttempt }> {
	const candidates = await resolveAttempts(env, modelName);
	const attempts = candidates.filter(({ channel }) => !opts.allowedChannelIds || opts.allowedChannelIds.includes(channel.id));
	if (!attempts.length && opts.allowedChannelIds) {
		throw new ApiError(403, "no_allowed_provider", `模型 ${modelName} 没有符合预算策略的可用渠道`);
	}
	if (attempts.length === 0) {
		throw new ApiError(503, "no_channel", `模型 ${modelName} 暂无可用的上游渠道`);
	}
	let lastError: unknown = null;
	let lastRes: Response | null = null;
	let lastAttempt: UpstreamAttempt | null = null;
	for (let i = 0; i < attempts.length; i++) {
		const attempt = attempts[i];
		try {
			const res = await callUpstream({
				...opts,
				baseUrl: attempt.baseUrl,
				apiKey: attempt.apiKey,
			});
			if (!res.ok && RETRY_STATUSES.has(res.status) && i < attempts.length - 1) {
				await markChannelCooldown(env, attempt.channel.id, 120).catch(() => {});
				lastRes = res;
				lastAttempt = attempt;
				continue;
			}
			return { res, attempt };
		} catch (err) {
			lastError = err;
			await markChannelCooldown(env, attempt.channel.id, 60).catch(() => {});
		}
	}
	if (lastRes && lastAttempt) {
		return { res: lastRes, attempt: lastAttempt };
	}
	throw lastError instanceof Error
		? lastError
		: new ApiError(502, "upstream_failed", "所有上游渠道均不可用");
}

/** 调用上游 OpenAI 兼容接口，返回原始 Response */
export async function callUpstream(
	opts: UpstreamCallOptions,
): Promise<Response> {
	const res = await fetch(joinUrl(opts.baseUrl, opts.path), {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${opts.apiKey}`,
			...opts.extraHeaders,
		},
		body: JSON.stringify(opts.body),
		signal: opts.signal,
	});
	return res;
}

/** 把上游错误响应转换为 ApiError */
export async function toUpstreamError(res: Response, label: string): Promise<ApiError> {
	let message = `${label} 上游返回 ${res.status}`;
	try {
		const data = (await res.json()) as {
			error?: { message?: string } | string;
			message?: string;
		};
		const err = typeof data.error === "string" ? data.error : data.error?.message;
		message = err ?? data.message ?? message;
	} catch {
		/* ignore */
	}
	const status = res.status >= 400 && res.status < 600 ? res.status : 502;
	return new ApiError(status, "upstream_error", message);
}
