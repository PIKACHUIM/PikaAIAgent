/**
 * 对话路由：/api/chat/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { callUpstreamWithFailover, toUpstreamError } from "../services/upstream";
import { collectMcpTools } from "../services/mcp-client";
import { createBuiltinTools } from "../services/builtin-tools";
import { runToolChat } from "../services/tool-chat";
import {
	chargeUsage,
	computeCostMicros,
	estimateTokens,
	getRateMultiplier,
} from "../services/billing";
import { assertBudgetHold, releaseBudget, reserveChatBudget } from "../services/budget";

export const chatRoutes = new Hono<HonoApp>();

chatRoutes.use("*", requireAuth);

/* ----------------------------- 会话管理 ----------------------------- */

chatRoutes.get("/conversations", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 100);
	const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
	const r = repo(c.env);
	const [items, total] = await Promise.all([
		r.conversations.listByUser(user.id, { limit, offset }),
		r.conversations.countByUser(user.id),
	]);
	return c.json({ conversations: items, total });
});

chatRoutes.post("/conversations", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json().catch(() => ({}))) as { title?: string };
	const conv = await repo(c.env).conversations.create({
		user_id: user.id,
		title: body.title?.trim() || "新对话",
	});
	return c.json({ conversation: conv });
});

chatRoutes.get("/conversations/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const conv = await r.conversations.findById(c.req.param("id"));
	if (!conv) throw notFound("会话不存在");
	if (conv.user_id !== user.id && user.role !== "admin") throw forbidden();
	const messages = await r.messages.listByConversation(conv.id);
	return c.json({ conversation: conv, messages });
});

chatRoutes.patch("/conversations/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { title?: string; starred?: boolean };
	const r = repo(c.env);
	const conv = await r.conversations.findById(c.req.param("id"));
	if (!conv) throw notFound("会话不存在");
	if (conv.user_id !== user.id) throw forbidden();
	const updated = await r.conversations.update(conv.id, {
		...(body.title !== undefined ? { title: body.title } : {}),
		...(body.starred !== undefined ? { starred: body.starred ? 1 : 0 } : {}),
	});
	return c.json({ conversation: updated });
});

chatRoutes.delete("/conversations/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const conv = await r.conversations.findById(c.req.param("id"));
	if (!conv) throw notFound("会话不存在");
	if (conv.user_id !== user.id) throw forbidden();
	await r.conversations.delete(conv.id);
	return c.json({ ok: true });
});

chatRoutes.delete("/messages/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const msg = await r.messages.findById(c.req.param("id"));
	if (!msg) throw notFound("消息不存在");
	if (msg.user_id !== user.id) throw forbidden();
	await r.messages.delete(msg.id);
	return c.json({ ok: true });
});

/* ------------------------------- 对话流 ------------------------------ */

interface ChatRequestBody {
	conversation_id?: string;
	message?: string;
	model?: string;
	workspace_id?: string;
	max_output_tokens?: number;
	files?: Array<{ url: string; mimeType?: string; fileName?: string }>;
	tool_permission?: "read" | "write" | "all";
}

chatRoutes.post("/completions", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();

	const body = (await c.req.json()) as ChatRequestBody;
	const text = (body.message ?? "").trim();
	if (!text) throw badRequest("消息不能为空");
	if (!body.model) throw badRequest("缺少 model 参数");
	if (body.conversation_id != null && typeof body.conversation_id !== "string") throw badRequest("conversation_id 无效");
	if (body.workspace_id != null && typeof body.workspace_id !== "string") throw badRequest("workspace_id 无效");
	const baseMultiplier = await getRateMultiplier(c.env, user);

	const r = repo(c.env);
	let conv = body.conversation_id
		? await r.conversations.findById(body.conversation_id)
		: null;
	if (body.conversation_id && !conv) throw notFound("会话不存在");
	if (conv && conv.user_id !== user.id) throw forbidden();
	if (body.workspace_id) {
		const workspace = await r.workspaces.findById(body.workspace_id);
		if (!workspace || workspace.user_id !== user.id) throw forbidden("工作区不属于当前用户");
		if (conv?.workspace_id && conv.workspace_id !== body.workspace_id) throw forbidden("会话已绑定到其他工作区");
	}

	if (!conv) {
		conv = await r.conversations.create({
			user_id: user.id,
			title: text.slice(0, 40),
			workspace_id: body.workspace_id ?? null,
		});
	} else if (body.workspace_id && !conv.workspace_id) {
		conv = await r.conversations.update(conv.id, { workspace_id: body.workspace_id });
	}

	const filesJson = body.files?.length ? JSON.stringify(body.files) : null;
	await r.messages.create({
		user_id: user.id,
		conversation_id: conv.id,
		role: "user",
		message: text,
		files: filesJson,
	});

	const history = await r.messages.listByConversation(conv.id);
	const [rules, skills, memories] = await Promise.all([
		r.rules.listEnabled(user.id),
		r.skills.listEnabled(user.id),
		r.memories.list(user.id),
	]);
	const systemParts: string[] = [];
	if (rules.length > 0) {
		systemParts.push(
			`# 用户规则\n${rules.map((x) => `## ${x.name}\n${x.content}`).join("\n\n")}`,
		);
	}
	if (memories.length > 0) {
		systemParts.push(
			`# 用户长期记忆\n${memories
				.map((m) => `- ${m.key}：${m.content}`)
				.join("\n")}`,
		);
	}
	if (skills.length > 0) {
		systemParts.push(
			`# 可用技能（需要时按描述调用其步骤，不要凭空声称已执行）\n${skills
				.map((x) => `- ${x.name}：${x.description || x.content.slice(0, 120)}`)
				.join("\n")}`,
		);
	}
	const upstreamMessages = [
		...(systemParts.length > 0
			? [{ role: "system", content: systemParts.join("\n\n") }]
			: []),
		...history.map((m) => ({ role: m.role, content: m.message })),
	];

	const start = Date.now();
	// 有 MCP 或内置工具时走工具调用循环（非流式），结果再以 SSE 返回
	const [mcpTools, builtinTools] = await Promise.all([
		collectMcpTools(c.env, user.id),
		createBuiltinTools(c.env, user),
	]);
	if (mcpTools.length > 0 || builtinTools.length > 0) {
		const modelInfo = await r.models.findByName(body.model);
		if (!modelInfo) throw notFound("模型不存在");
		const requestId = c.get("requestId");
		const budget = await reserveChatBudget(c.env, {
			requestId,
			user,
			model: modelInfo,
			message: upstreamMessages.map((message) => message.content).join("\n"),
			maxOutputTokens: body.max_output_tokens,
			apiKeyId: c.get("apiKeyId"),
			workspaceId: conv.workspace_id ?? null,
			sessionId: conv.id,
			baseMultiplier,
			rounds: 3,
		});
		let result: Awaited<ReturnType<typeof runToolChat>>;
		try {
			result = await runToolChat(
				c.env,
				body.model,
				upstreamMessages,
				mcpTools,
				3,
				body.tool_permission ?? "write",
				builtinTools,
				{
					maxOutputTokens: budget.maxOutputTokens / 3,
					allowedChannelIds: budget.allowedChannelIds,
					beforeRound: () => assertBudgetHold(c.env, requestId, budget),
				},
			);
		} catch (error) {
			await releaseBudget(c.env, requestId);
			throw error;
		}
		const usageInfo = {
			prompt_tokens: result.promptTokens,
			completion_tokens: result.completionTokens,
		};
		const saved = await r.messages.create({
			user_id: user.id,
			conversation_id: conv.id,
			role: "assistant",
			message: result.text,
			model: body.model,
			usage: JSON.stringify(usageInfo),
		});
		await r.conversations.touch(conv.id);
		const cost = computeCostMicros(modelInfo, budget.rateMultiplier, {
			promptTokens: result.promptTokens,
			completionTokens: result.completionTokens,
		});
		await chargeUsage(c.env, user, {
			requestId,
			model: modelInfo,
			channelId: modelInfo.channel_id,
			promptTokens: result.promptTokens,
			completionTokens: result.completionTokens,
			costMicros: cost,
			apiKeyId: c.get("apiKeyId"),
			requestDurationMs: Date.now() - start,
			budgetRequestId: requestId,
		});
		const encoder = new TextEncoder();
		const payload = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({ type: "delta", text: result.text })}\n\n`,
					),
				);
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: "done",
							conversation_id: conv.id,
							message_id: saved.id,
							usage: usageInfo,
							cost_micros: cost,
							tool_calls: result.toolCalls.map((t) => t.name),
						})}\n\n`,
					),
				);
				controller.close();
			},
		});
		return new Response(payload, {
			headers: {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-cache",
				connection: "keep-alive",
				"x-conversation-id": conv.id,
			},
		});
	}

	const modelInfo = await r.models.findByName(body.model);
	if (!modelInfo) throw notFound("模型不存在");
	const requestId = c.get("requestId");
	const budget = await reserveChatBudget(c.env, {
		requestId,
		user,
		model: modelInfo,
		message: upstreamMessages.map((message) => message.content).join("\n"),
		maxOutputTokens: body.max_output_tokens,
		apiKeyId: c.get("apiKeyId"),
		workspaceId: conv.workspace_id ?? null,
		sessionId: conv.id,
		baseMultiplier,
	});
	let upstream: Awaited<ReturnType<typeof callUpstreamWithFailover>>;
	try {
		upstream = await callUpstreamWithFailover(c.env, body.model, {
			path: "/chat/completions",
			allowedChannelIds: budget.allowedChannelIds,
			body: {
				model: body.model,
				messages: upstreamMessages,
				stream: true,
				max_tokens: budget.maxOutputTokens,
				stream_options: { include_usage: true },
			},
			signal: c.req.raw.signal,
		});
	} catch (error) {
		await releaseBudget(c.env, requestId);
		throw error;
	}
	const { res: upstreamRes, attempt: upstreamAttempt } = upstream;
	if (!upstreamRes.ok) {
		await releaseBudget(c.env, requestId);
		throw await toUpstreamError(upstreamRes, "对话");
	}

	const conversationId = conv.id;
	const model = upstreamAttempt.model;
	const channelId = upstreamAttempt.channel.id;
	const apiKeyId = c.get("apiKeyId");
	const env = c.env;
	const reader = upstreamRes.body?.getReader();
	if (!reader) {
		await releaseBudget(env, requestId);
		throw new Error("上游未返回流");
	}

	let assistantText = "";
	let usage: { prompt?: number; completion?: number } = {};
	let buffer = "";
	const sseEncoder = new TextEncoder();
	const estimatedPrompt = estimateTokens(
		upstreamMessages.map((m) => String(m.content)).join("\n"),
	);

	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) {
				const promptTokens = usage.prompt ?? estimatedPrompt;
				const completionTokens = usage.completion ?? estimateTokens(assistantText);
				const saved = await r.messages.create({
					user_id: user.id,
					conversation_id: conversationId,
					role: "assistant",
					message: assistantText,
					model: model.name,
					usage: JSON.stringify({
						prompt_tokens: promptTokens,
						completion_tokens: completionTokens,
					}),
				});
				await r.conversations.touch(conversationId);
				const cost = computeCostMicros(model, budget.rateMultiplier, {
					promptTokens,
					completionTokens,
				});
				try {
					await chargeUsage(env, user, {
						requestId,
						model,
						channelId,
						promptTokens,
						completionTokens,
						costMicros: cost,
						apiKeyId,
						requestDurationMs: Date.now() - start,
						budgetRequestId: requestId,
					});
				} catch (error) {
					await releaseBudget(env, requestId);
					throw error;
				}
				controller.enqueue(
					sseEncoder.encode(
						`data: ${JSON.stringify({
							type: "done",
							conversation_id: conversationId,
							message_id: saved.id,
							usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
							cost_micros: cost,
						})}\n\n`,
					),
				);
				controller.close();
				return;
			}

			buffer += new TextDecoder().decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("data:")) continue;
				const payload = trimmed.slice(5).trim();
				if (payload === "[DONE]") continue;
				try {
					const chunk = JSON.parse(payload) as {
						usage?: { prompt_tokens?: number; completion_tokens?: number };
						choices?: Array<{ delta?: { content?: string } }>;
					};
					if (chunk.usage) {
						usage = {
							prompt: chunk.usage.prompt_tokens,
							completion: chunk.usage.completion_tokens,
						};
					}
					const delta = chunk.choices?.[0]?.delta?.content;
					if (delta) {
						assistantText += delta;
						controller.enqueue(
							sseEncoder.encode(
								`data: ${JSON.stringify({ type: "delta", text: delta })}\n\n`,
							),
						);
					}
				} catch {
					/* 忽略非 JSON 行 */
				}
			}
		},
		async cancel(reason) {
			await reader.cancel(reason);
			await releaseBudget(env, requestId);
		},
	});

	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache",
			connection: "keep-alive",
			"x-conversation-id": conversationId,
		},
	});
});
