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
