/**
 * 带 MCP 工具调用的对话循环
 */

import type { AppEnv } from "../env";
import type { AgentTool } from "./mcp-client";
import type { BuiltinTool } from "./builtin-tools";
import { callMcpTool } from "./mcp-client";
import { callUpstreamWithFailover, toUpstreamError } from "./upstream";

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

export type ToolPermission = "read" | "write" | "all";
export type ToolLevel = "read" | "write" | "destructive";

const DESTRUCTIVE = /(delete|remove|drop|destroy|truncate|purge|reset|kill|exec|shell|command|overwrite)/i;
const WRITE = /(create|update|set|add|insert|patch|put|post|send|upload|edit|move|rename|install|run|write|save|publish|generate)/i;

/** 按工具名/描述粗分权限等级，未知一律按写操作处理 */
export function classifyTool(name: string, description?: string): ToolLevel {
	const text = `${name} ${description ?? ""}`;
	if (DESTRUCTIVE.test(text)) return "destructive";
	if (WRITE.test(text)) return "write";
	return "read";
}

function allow(level: ToolLevel, permission: ToolPermission): boolean {
	if (permission === "all") return true;
	if (permission === "write") return level !== "destructive";
	return level === "read";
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
	permission: ToolPermission = "write",
	builtins: BuiltinTool[] = [],
	budget?: { maxOutputTokens: number; allowedChannelIds?: readonly string[]; beforeRound: (round: number) => Promise<void> },
): Promise<ToolChatResult> {
	const byAlias = new Map(tools.map((t) => [t.alias, t]));
	const builtinByName = new Map(builtins.map((t) => [t.name, t]));
	const toolDefs = [
		...tools.map((t) => ({
			type: "function" as const,
			function: {
				name: t.alias,
				description: t.tool.description ?? `${t.server.name} / ${t.tool.name}`,
				parameters: t.tool.inputSchema ?? { type: "object", properties: {} },
			},
		})),
		...builtins.map((t) => ({
			type: "function" as const,
			function: {
				name: t.name,
				description: t.description,
				parameters: t.parameters,
			},
		})),
	];

	const history: ChatMessage[] = messages.map((m) => ({
		role: m.role as ChatMessage["role"],
		content: m.content,
	}));
	let promptTokens = 0;
	let completionTokens = 0;
	const calls: ToolChatResult["toolCalls"] = [];

	for (let round = 0; round < maxRounds; round++) {
		if (budget) {
			if (!Number.isSafeInteger(budget.maxOutputTokens) || budget.maxOutputTokens < 1) {
				throw new Error("budget_preflight_rejected");
			}
			try {
				await budget.beforeRound(round);
			} catch {
				throw new Error("budget_preflight_rejected");
			}
		}
		const { res } = await callUpstreamWithFailover(env, modelName, {
			allowedChannelIds: budget?.allowedChannelIds,
			path: "/chat/completions",
			body: {
				model: modelName,
				messages: history,
				tools: toolDefs,
				tool_choice: "auto",
				...(budget ? { max_tokens: budget.maxOutputTokens } : {}),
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
			const builtin = builtinByName.get(call.function.name);
			let result: string;
			if (builtin) {
				const level = classifyTool(builtin.name, builtin.description);
				if (!allow(level, permission)) {
					result = `工具 ${builtin.name} 需要更高权限（当前：${permission}），已阻止执行。`;
				} else {
					let args: Record<string, unknown> = {};
					try {
						args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
					} catch {
						args = {};
					}
					try {
						result = await builtin.execute(args);
					} catch (err) {
						result = `工具调用失败：${err instanceof Error ? err.message : String(err)}`;
					}
				}
				calls.push({
					name: builtin.name,
					args: call.function.arguments,
					result: result.slice(0, 2000),
				});
			} else if (!mapped) {
				result = `未知工具：${call.function.name}`;
			} else if (!allow(classifyTool(mapped.tool.name, mapped.tool.description), permission)) {
				result = `工具 ${mapped.server.name}/${mapped.tool.name} 需要更高权限（当前：${permission}），已阻止执行。`;
				calls.push({
					name: `${mapped.server.name}/${mapped.tool.name}`,
					args: call.function.arguments,
					result,
				});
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
