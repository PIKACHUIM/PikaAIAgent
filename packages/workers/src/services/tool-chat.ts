/**
 * 带 MCP 工具调用的对话循环
 */

import type { AppEnv } from "../env";
import type { AgentTool } from "./mcp-client";
import { callMcpTool } from "./mcp-client";
import { callUpstream, resolveUpstream, toUpstreamError } from "./upstream";

interface ToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

interface ChatMessage {
	role: "system" | "user" | "assistant" | "tool";
	content: string;
	tool_calls?: ToolCall[];
	tool_call_id?: string;
}

export interface ToolChatResult {
	text: string;
	promptTokens: number;
	completionTokens: number;
	toolCalls: Array<{ name: string; args: string; result: string }>;
}

export async function runToolChat(
	env: AppEnv,
	modelName: string,
	messages: Array<{ role: string; content: string }>,
	tools: AgentTool[],
	maxRounds = 3,
): Promise<ToolChatResult> {
	const upstream = await resolveUpstream(env, modelName);
	const byAlias = new Map(tools.map((t) => [t.alias, t]));
	const toolDefs = tools.map((t) => ({
		type: "function" as const,
		function: {
			name: t.alias,
			description: t.tool.description ?? `${t.server.name} / ${t.tool.name}`,
			parameters: t.tool.inputSchema ?? { type: "object", properties: {} },
		},
	}));

	const history: ChatMessage[] = messages.map((m) => ({
		role: m.role as ChatMessage["role"],
		content: m.content,
	}));
	let promptTokens = 0;
	let completionTokens = 0;
	const calls: ToolChatResult["toolCalls"] = [];

	for (let round = 0; round < maxRounds; round++) {
		const res = await callUpstream({
			baseUrl: upstream.baseUrl,
			apiKey: upstream.apiKey,
			path: "/chat/completions",
			body: {
				model: upstream.model.name,
				messages: history,
				tools: toolDefs,
				tool_choice: "auto",
			},
		});
		if (!res.ok) throw await toUpstreamError(res, "对话");
		const data = (await res.json()) as {
			usage?: { prompt_tokens?: number; completion_tokens?: number };
			choices?: Array<{
				finish_reason?: string;
				message?: { content?: string; tool_calls?: ToolCall[] };
			}>;
		};
		promptTokens += data.usage?.prompt_tokens ?? 0;
		completionTokens += data.usage?.completion_tokens ?? 0;

		const choice = data.choices?.[0];
		const content = choice?.message?.content ?? "";
		const toolCalls = choice?.message?.tool_calls ?? [];
		if (toolCalls.length === 0) {
			return { text: content, promptTokens, completionTokens, toolCalls: calls };
		}

		history.push({ role: "assistant", content, tool_calls: toolCalls });
		for (const call of toolCalls) {
			const mapped = byAlias.get(call.function.name);
			let result: string;
			if (!mapped) {
				result = `未知工具：${call.function.name}`;
			} else {
				let args: Record<string, unknown> = {};
				try {
					args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
				} catch {
					args = {};
				}
				try {
					result = await callMcpTool(mapped.server, mapped.tool.name, args);
				} catch (err) {
					result = `工具调用失败：${err instanceof Error ? err.message : String(err)}`;
				}
				calls.push({
					name: `${mapped.server.name}/${mapped.tool.name}`,
					args: call.function.arguments,
					result: result.slice(0, 2000),
				});
			}
			history.push({
				role: "tool",
				content: result.slice(0, 8000),
				tool_call_id: call.id,
			});
		}
	}

	return {
		text: "工具调用轮次已达上限，请缩小问题范围后重试。",
		promptTokens,
		completionTokens,
		toolCalls: calls,
	};
}
