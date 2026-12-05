/**
 * OpenAI 兼容网关：/v1/models、/v1/chat/completions、/v1/images/generations、/v1/videos/generations
 */

import { Hono } from "hono";
import { gatewayIdempotency } from "../middleware/gateway-idempotency";
import type { HonoApp } from "../types/hono";
import { requireAuth, repo } from "../middleware/auth";
import { badRequest, notFound } from "../lib/api-error";
import {
	assertCanSpend,
	chargeUsage,
	computeCostMicros,
	estimateTokens,
	getRateMultiplier,
} from "../services/billing";
import {
	callUpstreamWithFailover,
	resolveUpstream,
	toUpstreamError,
} from "../services/upstream";
import {
	assertCapability,
	generateImages,
	generateVideo,
} from "../services/media";
import type { Model } from "../db/types";

export const gatewayRoutes = new Hono<HonoApp>();

gatewayRoutes.use("*", requireAuth);
gatewayRoutes.use("*", gatewayIdempotency);

gatewayRoutes.get("/models", async (c) => {
	const models = await repo(c.env).models.listAll(true);
	return c.json({
		object: "list",
		data: models.map((m) => ({
			id: m.name,
			object: "model",
			created: Math.floor(new Date(m.created_at).getTime() / 1000),
			owned_by: m.channel_id,
			display_name: m.display_name,
			capabilities: safeJson<Record<string, boolean>>(m.capabilities, {
				chat: true,
			}),
			pricing: {
				input_per_m_tokens_micros: m.input_price_per_m_tokens,
				output_per_m_tokens_micros: m.output_price_per_m_tokens,
				per_request_micros: m.per_request_price,
			},
		})),
	});
});

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

interface ChatBody {
	model?: string;
	messages?: Array<{ role: string; content: unknown }>;
	stream?: boolean;
	temperature?: number;
	max_tokens?: number;
	[key: string]: unknown;
}

gatewayRoutes.post("/chat/completions", async (c) => {
	const user = c.get("user");
	if (!user) throw new Error("unreachable");
	const body = (await c.req.json()) as ChatBody;
	if (!body.model) throw badRequest("缺少 model 参数");
	if (!Array.isArray(body.messages) || body.messages.length === 0) {
		throw badRequest("缺少 messages 参数");
	}

	await assertCanSpend(c.env, user);
	const multiplier = await getRateMultiplier(c.env, user);
	const apiKeyId = c.get("apiKeyId");

	const promptText = body.messages
		.map((m) =>
			typeof m.content === "string"
				? m.content
				: JSON.stringify(m.content ?? ""),
		)
		.join("\n");
	const estimatedPrompt = estimateTokens(promptText);

	const start = Date.now();
	const { res: upstreamRes, attempt: upstream } =
		await callUpstreamWithFailover(c.env, body.model, {
			path: "/chat/completions",
			body: {
				...body,
				model: body.model,
				stream: Boolean(body.stream),
			},
			signal: c.req.raw.signal,
		});

	if (!upstreamRes.ok) throw await toUpstreamError(upstreamRes, "对话");

	if (!body.stream) {
		const data = (await upstreamRes.json()) as {
			usage?: { prompt_tokens?: number; completion_tokens?: number };
			choices?: Array<{ message?: { content?: string } }>;
		};
		const promptTokens = data.usage?.prompt_tokens ?? estimatedPrompt;
		const completionTokens =
			data.usage?.completion_tokens ??
			estimateTokens(data.choices?.[0]?.message?.content ?? "");
		const cost = computeCostMicros(upstream.model, multiplier, {
			promptTokens,
			completionTokens,
		});
		await chargeUsage(c.env, user, {
			requestId: c.get("requestId"),
			model: upstream.model,
			channelId: upstream.channel.id,
			promptTokens,
			completionTokens,
			costMicros: cost,
			apiKeyId,
			requestDurationMs: Date.now() - start,
		});
		return c.json(data);
	}

	const model = upstream.model;
	const channelId = upstream.channel.id;
	const env = c.env;
	const reader = upstreamRes.body?.getReader();
	if (!reader) throw new Error("上游未返回流");

	const decoder = new TextDecoder();
	let buffer = "";
	let cancelled = false;
	let completionText = "";
	let usageTokens: { prompt?: number; completion?: number } = {};

	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (cancelled) return;
			if (done) throw new Error("上游流缺少 [DONE] 结束事件");
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("data:")) continue;
				const payload = trimmed.slice(5).trim();
				if (payload === "[DONE]") {
					const promptTokens = usageTokens.prompt ?? estimatedPrompt;
					const completionTokens =
						usageTokens.completion ?? estimateTokens(completionText);
					const cost = computeCostMicros(model, multiplier, {
						promptTokens,
						completionTokens,
					});
					await chargeUsage(env, user, {
						requestId: c.get("requestId"),
						model,
						channelId,
						promptTokens,
						completionTokens,
						costMicros: cost,
						apiKeyId,
						requestDurationMs: Date.now() - start,
					});
					if (!cancelled) {
						controller.enqueue(value);
						controller.close();
					}
					await reader.cancel();
					return;
				}
				try {
					const chunk = JSON.parse(payload) as {
						usage?: { prompt_tokens?: number; completion_tokens?: number };
						choices?: Array<{ delta?: { content?: string } }>;
					};
					if (chunk.usage) {
						usageTokens = {
							prompt: chunk.usage.prompt_tokens,
							completion: chunk.usage.completion_tokens,
						};
					}
					const delta = chunk.choices?.[0]?.delta?.content;
					if (delta) completionText += delta;
				} catch {
					/* 忽略非 JSON 行 */
				}
			}
			controller.enqueue(value);
		},
		cancel(reason) {
			cancelled = true;
			return reader.cancel(reason);
		},
	});

	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache",
			connection: "keep-alive",
		},
	});
});

interface ImageBody {
	model?: string;
	prompt?: string;
	n?: number;
	size?: string;
}

gatewayRoutes.post("/images/generations", async (c) => {
	const user = c.get("user");
	if (!user) throw new Error("unreachable");
	const body = (await c.req.json()) as ImageBody;
	if (!body.prompt) throw badRequest("缺少 prompt 参数");
	const modelName = body.model ?? "gpt-image-1";

	await assertCanSpend(c.env, user);
	await assertCapability(c.env, modelName, "image");
	const upstream = await resolveUpstream(c.env, modelName);
	const multiplier = await getRateMultiplier(c.env, user);

	const result = await generateImages(c.env, user, {
		model: modelName,
		prompt: body.prompt,
		n: body.n,
		size: body.size,
	});
	const cost = computeCostMicros(
		upstream.model,
		multiplier,
		{
			promptTokens: 0,
			completionTokens: 0,
		},
		true,
	);
	await chargeUsage(c.env, user, {
		requestId: c.get("requestId"),
		model: upstream.model,
		channelId: upstream.channel.id,
		promptTokens: 0,
		completionTokens: 0,
		costMicros: cost,
		apiKeyId: c.get("apiKeyId"),
	});

	return c.json({
		created: Math.floor(Date.now() / 1000),
		data: result.urls.map((url) => ({ url })),
		...(result.revisedPrompt ? { revised_prompt: result.revisedPrompt } : {}),
	});
});

interface VideoBody {
	model?: string;
	prompt?: string;
	duration?: number;
	aspect_ratio?: string;
}

gatewayRoutes.post("/videos/generations", async (c) => {
	const user = c.get("user");
	if (!user) throw new Error("unreachable");
	const body = (await c.req.json()) as VideoBody;
	if (!body.prompt) throw badRequest("缺少 prompt 参数");
	const modelName = body.model;
	if (!modelName) throw badRequest("缺少 model 参数");

	await assertCanSpend(c.env, user);
	await assertCapability(c.env, modelName, "video");
	const upstream = await resolveUpstream(c.env, modelName);
	const multiplier = await getRateMultiplier(c.env, user);

	const result = await generateVideo(c.env, user, {
		model: modelName,
		prompt: body.prompt,
		duration: body.duration,
		aspectRatio: body.aspect_ratio,
	});
	const cost = computeCostMicros(
		upstream.model,
		multiplier,
		{
			promptTokens: 0,
			completionTokens: 0,
		},
		true,
	);
	await chargeUsage(c.env, user, {
		requestId: c.get("requestId"),
		model: upstream.model,
		channelId: upstream.channel.id,
		promptTokens: 0,
		completionTokens: 0,
		costMicros: cost,
		apiKeyId: c.get("apiKeyId"),
	});

	return c.json({
		created: Math.floor(Date.now() / 1000),
		data: [{ url: result.url }],
		task_id: result.taskId,
	});
});

export { safeJson };
export type { Model };
