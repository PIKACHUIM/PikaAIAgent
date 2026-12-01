/**
 * 内置工具：联网搜索、网页抓取、生图
 * 与 MCP 工具共用对话工具循环。
 */

import type { AppEnv } from "../env";
import type { User } from "../db/types";
import { repo } from "../middleware/auth";
import { generateImages } from "./media";
import { chargeUsage, computeCostMicros, getRateMultiplier } from "./billing";

export interface BuiltinTool {
	name: string;
	description: string;
	parameters: unknown;
	execute: (args: Record<string, unknown>) => Promise<string>;
}

export function stripHtml(input: string): string {
	return input
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/\s+/g, " ")
		.trim();
}

export function assertPublicUrl(raw: string): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error("URL 格式不正确");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("只支持 http/https");
	}
	const host = url.hostname.toLowerCase();
	const blocked =
		host === "localhost" ||
		host === "0.0.0.0" ||
		host === "::1" ||
		host.endsWith(".local") ||
		/^127\./.test(host) ||
		/^10\./.test(host) ||
		/^192\.168\./.test(host) ||
		/^169\.254\./.test(host) ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(host);
	if (blocked) throw new Error("不允许访问内网地址");
	return url;
}

export async function braveSearch(
	env: AppEnv,
	query: string,
	count: number,
): Promise<string> {
	if (!env.BRAVE_API_KEY) return "未配置 BRAVE_API_KEY，无法联网搜索。";
	const url = new URL("https://api.search.brave.com/res/v1/web/search");
	url.searchParams.set("q", query);
	url.searchParams.set("count", String(Math.min(Math.max(count, 1), 8)));
	const res = await fetch(url.toString(), {
		headers: {
			accept: "application/json",
			"x-subscription-token": env.BRAVE_API_KEY,
		},
	});
	if (!res.ok) return `搜索失败：${res.status} ${(await res.text()).slice(0, 200)}`;
	const data = (await res.json()) as {
		web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
	};
	const results = data.web?.results ?? [];
	if (results.length === 0) return "没有找到相关结果。";
	return results
		.map((r, i) => {
			const title = stripHtml(r.title ?? "");
			const desc = stripHtml(r.description ?? "");
			return `${i + 1}. ${title}\n${r.url ?? ""}\n${desc}`;
		})
		.join("\n\n");
}

export async function fetchPage(url: string): Promise<string> {
	const target = assertPublicUrl(url);
	const res = await fetch(target.toString(), {
		headers: {
			"user-agent":
				"Mozilla/5.0 (compatible; PikaAI/0.1; +https://github.com/PIKACHUIM/PikaAIAgent)",
		},
	});
	if (!res.ok) return `抓取失败：${res.status}`;
	const type = res.headers.get("content-type") ?? "";
	if (!type.includes("text/html") && !type.includes("text/plain")) {
		return `不支持的内容类型：${type || "未知"}`;
	}
	const text = await res.text();
	return stripHtml(text).slice(0, 8000);
}

/** 仅在已配置搜索/抓取能力或存在生图模型时返回工具，避免普通对话强制走工具轮次 */
export async function createBuiltinTools(
	env: AppEnv,
	user: User,
): Promise<BuiltinTool[]> {
	const tools: BuiltinTool[] = [];

	if (env.BRAVE_API_KEY) {
		tools.push({
			name: "web_search",
			description: "搜索互联网获取实时信息，返回标题、链接和摘要。",
			parameters: {
				type: "object",
				properties: {
					query: { type: "string", description: "搜索关键词" },
					count: { type: "number", description: "结果数量，1-8" },
				},
				required: ["query"],
			},
			execute: async (args) =>
				braveSearch(
					env,
					String(args.query ?? "").trim(),
					Number(args.count ?? 5) || 5,
				),
		});
	}

	if (env.BROWSER_URL || env.BRAVE_API_KEY) {
		tools.push({
			name: "fetch_url",
			description: "抓取一个公开网页并返回纯文本内容（最多 8000 字）。",
			parameters: {
				type: "object",
				properties: { url: { type: "string", description: "http/https 链接" } },
				required: ["url"],
			},
			execute: async (args) => fetchPage(String(args.url ?? "").trim()),
		});
	}

	const models = await repo(env).models.listAll(true);
	const imageModel = models.find((m) => {
		try {
			return (JSON.parse(m.capabilities) as { image?: boolean }).image === true;
		} catch {
			return false;
		}
	});
	if (imageModel) {
		tools.push({
			name: "generate_image",
			description: `根据文字描述生成图片。可用模型：${imageModel.name}`,
			parameters: {
				type: "object",
				properties: {
					prompt: { type: "string", description: "图片描述" },
					size: { type: "string", description: "尺寸，如 1024x1024" },
				},
				required: ["prompt"],
			},
			execute: async (args) => {
				const prompt = String(args.prompt ?? "").trim();
				if (!prompt) return "prompt 不能为空";
				const result = await generateImages(env, user, {
					model: imageModel.name,
					prompt,
					size: typeof args.size === "string" ? args.size : undefined,
				});
				const model = await repo(env).models.findByName(imageModel.name);
				if (model) {
					const multiplier = await getRateMultiplier(env, user);
					const cost = computeCostMicros(model, multiplier, {
						promptTokens: 0,
						completionTokens: 0,
					});
					if (cost > 0) {
						await chargeUsage(env, user, {
							model,
							channelId: model.channel_id,
							promptTokens: 0,
							completionTokens: 0,
							costMicros: cost,
						}).catch((err) => console.error("[Builtin] 生图计费失败", err));
					}
				}
				return `已生成图片：\n${result.urls.join("\n")}`;
			},
		});
	}

	return tools;
}
