/**
 * MCP Streamable HTTP 客户端：工具列表与调用
 */

import type { AppEnv } from "../env";
import type { McpServer } from "../db/types";
import { repo } from "../middleware/auth";

export interface McpTool {
	name: string;
	description?: string;
	inputSchema?: unknown;
}

function headersOf(server: McpServer): Record<string, string> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	if (server.headers) {
		try {
			Object.assign(headers, JSON.parse(server.headers) as Record<string, string>);
		} catch {
			/* ignore */
		}
	}
	return headers;
}

async function rpc(
	server: McpServer,
	id: number,
	method: string,
	params?: unknown,
): Promise<{ result?: unknown; error?: { message?: string } }> {
	const res = await fetch(server.url, {
		method: "POST",
		headers: headersOf(server),
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});
	const text = await res.text();
	if (!res.ok) throw new Error(`MCP ${method} 失败：${res.status} ${text.slice(0, 200)}`);
	const dataLine = text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.startsWith("data:"))
		.pop();
	const raw = dataLine ? dataLine.slice(5).trim() : text;
	return JSON.parse(raw) as { result?: unknown; error?: { message?: string } };
}

export async function listMcpTools(server: McpServer): Promise<McpTool[]> {
	await rpc(server, 1, "initialize", {
		protocolVersion: "2024-11-05",
		capabilities: {},
		clientInfo: { name: "pika-ai", version: "0.1.0" },
	}).catch(() => undefined);
	const res = await rpc(server, 2, "tools/list", {});
	if (res.error) throw new Error(res.error.message ?? "MCP tools/list 错误");
	const result = res.result as { tools?: McpTool[] } | undefined;
	return result?.tools ?? [];
}

export async function callMcpTool(
	server: McpServer,
	name: string,
	args: Record<string, unknown>,
): Promise<string> {
	const res = await rpc(server, 3, "tools/call", { name, arguments: args });
	if (res.error) return `工具调用失败：${res.error.message ?? "未知错误"}`;
	const result = res.result as
		| { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
		| undefined;
	const text = (result?.content ?? [])
		.map((c) => c.text ?? "")
		.filter(Boolean)
		.join("\n");
	return text || JSON.stringify(result ?? {});
}

export interface AgentTool {
	server: McpServer;
	tool: McpTool;
	/** 暴露给模型的名字：serverName__toolName */
	alias: string;
}

function sanitize(input: string): string {
	return input.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
}

/** 汇总用户可用 MCP 工具（带服务器前缀） */
export async function collectMcpTools(
	env: AppEnv,
	userId: string,
): Promise<AgentTool[]> {
	const servers = await repo(env).mcpServers.listEnabled(userId);
	const out: AgentTool[] = [];
	for (const server of servers) {
		try {
			const tools = await listMcpTools(server);
			for (const tool of tools) {
				out.push({
					server,
					tool,
					alias: `${sanitize(server.name)}__${sanitize(tool.name)}`,
				});
			}
		} catch (err) {
			console.error("[MCP] 列表失败", server.name, err);
		}
	}
	return out;
}
