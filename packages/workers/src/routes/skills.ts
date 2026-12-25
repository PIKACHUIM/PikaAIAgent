/**
 * Skills / Rules / MCP / SkillHub 路由：/api/skills、/api/rules、/api/mcp
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { marketplaceRoutes } from "./marketplace";

export const skillsRoutes = new Hono<HonoApp>();
skillsRoutes.use("*", requireAuth);
skillsRoutes.route("/marketplace", marketplaceRoutes);

function isAdmin(user: { role: string }): boolean {
	return user.role === "admin";
}

function assertOwner(
	row: { owner_id: string | null },
	user: { id: string; role: string },
): void {
	if (row.owner_id === null) {
		if (!isAdmin(user)) throw forbidden("全局条目仅管理员可修改");
		return;
	}
	if (row.owner_id !== user.id) throw forbidden();
}

/* ------------------------------- Skills ------------------------------ */

skillsRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ skills: await repo(c.env).skills.list(user.id) });
});

skillsRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		name?: string;
		description?: string;
		content?: string;
		global?: boolean;
	};
	if (!body.name || !body.content) throw badRequest("name 与 content 必填");
	const ownerId = body.global ? (isAdmin(user) ? null : user.id) : user.id;
	const skill = await repo(c.env).skills.create({
		owner_id: ownerId,
		name: body.name,
		description: body.description,
		content: body.content,
	});
	return c.json({ skill });
});

skillsRoutes.patch("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const skill = await r.skills.findById(c.req.param("id"));
	if (!skill) throw notFound("技能不存在");
	assertOwner(skill, user);
	const body = (await c.req.json()) as {
		name?: string;
		description?: string;
		content?: string;
		enabled?: boolean;
	};
	const updated = await r.skills.update(skill.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.description !== undefined ? { description: body.description } : {}),
		...(body.content !== undefined ? { content: body.content } : {}),
		...(body.enabled !== undefined ? { enabled: body.enabled ? 1 : 0 } : {}),
	});
	return c.json({ skill: updated });
});

skillsRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const skill = await r.skills.findById(c.req.param("id"));
	if (!skill) throw notFound("技能不存在");
	assertOwner(skill, user);
	await r.skills.delete(skill.id);
	return c.json({ ok: true });
});

/* ------------------------------- Rules ------------------------------- */

skillsRoutes.get("/rules/all", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ rules: await repo(c.env).rules.list(user.id) });
});

skillsRoutes.post("/rules", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { name?: string; content?: string; global?: boolean };
	if (!body.name || !body.content) throw badRequest("name 与 content 必填");
	const ownerId = body.global ? (isAdmin(user) ? null : user.id) : user.id;
	const rule = await repo(c.env).rules.create({
		owner_id: ownerId,
		name: body.name,
		content: body.content,
	});
	return c.json({ rule });
});

skillsRoutes.patch("/rules/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const rules = await r.rules.list(user.id);
	const rule = rules.find((x) => x.id === c.req.param("id"));
	if (!rule) throw notFound("规则不存在");
	assertOwner(rule, user);
	const body = (await c.req.json()) as {
		name?: string;
		content?: string;
		enabled?: boolean;
	};
	const updated = await r.rules.update(rule.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.content !== undefined ? { content: body.content } : {}),
		...(body.enabled !== undefined ? { enabled: body.enabled ? 1 : 0 } : {}),
	});
	return c.json({ rule: updated });
});

skillsRoutes.delete("/rules/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const rules = await r.rules.list(user.id);
	const rule = rules.find((x) => x.id === c.req.param("id"));
	if (!rule) throw notFound("规则不存在");
	assertOwner(rule, user);
	await r.rules.delete(rule.id);
	return c.json({ ok: true });
});

/* -------------------------------- MCP -------------------------------- */

skillsRoutes.get("/mcp/all", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ servers: await repo(c.env).mcpServers.list(user.id) });
});

skillsRoutes.post("/mcp", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		name?: string;
		url?: string;
		transport?: string;
		headers?: Record<string, string>;
		global?: boolean;
	};
	if (!body.name || !body.url) throw badRequest("name 与 url 必填");
	const ownerId = body.global ? (isAdmin(user) ? null : user.id) : user.id;
	const server = await repo(c.env).mcpServers.create({
		owner_id: ownerId,
		name: body.name,
		url: body.url,
		transport: body.transport,
		headers: body.headers ? JSON.stringify(body.headers) : null,
	});
	return c.json({ server });
});

skillsRoutes.patch("/mcp/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const server = await r.mcpServers.findById(c.req.param("id"));
	if (!server) throw notFound("MCP 服务不存在");
	assertOwner(server, user);
	const body = (await c.req.json()) as {
		name?: string;
		url?: string;
		headers?: Record<string, string>;
		enabled?: boolean;
	};
	const updated = await r.mcpServers.update(server.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.url !== undefined ? { url: body.url } : {}),
		...(body.headers !== undefined ? { headers: JSON.stringify(body.headers) } : {}),
		...(body.enabled !== undefined ? { enabled: body.enabled ? 1 : 0 } : {}),
	});
	return c.json({ server: updated });
});

skillsRoutes.delete("/mcp/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const server = await r.mcpServers.findById(c.req.param("id"));
	if (!server) throw notFound("MCP 服务不存在");
	assertOwner(server, user);
	await r.mcpServers.delete(server.id);
	return c.json({ ok: true });
});

/** 拉取 MCP 工具列表（JSON-RPC over HTTP，兼容 SSE 响应） */
skillsRoutes.post("/mcp/:id/tools", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const server = await r.mcpServers.findById(c.req.param("id"));
	if (!server) throw notFound("MCP 服务不存在");
	assertOwner(server, user);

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

	const call = async (id: number, method: string, params?: unknown) => {
		const res = await fetch(server.url, {
			method: "POST",
			headers,
			body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
		});
		const text = await res.text();
		if (!res.ok) throw new Error(`MCP ${method} 失败：${res.status} ${text.slice(0, 200)}`);
		const jsonLine = text
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l.startsWith("data:"))
			.pop();
		const raw = jsonLine ? jsonLine.slice(5).trim() : text;
		return JSON.parse(raw) as {
			result?: { tools?: Array<{ name: string; description?: string; inputSchema?: unknown }> };
			error?: { message?: string };
		};
	};

	try {
		await call(1, "initialize", {
			protocolVersion: "2024-11-05",
			capabilities: {},
			clientInfo: { name: "sahayi", version: "0.1.0" },
		}).catch(() => undefined);
		const result = await call(2, "tools/list", {});
		if (result.error) throw new Error(result.error.message ?? "MCP 错误");
		const tools = result.result?.tools ?? [];
		await r.mcpServers.update(server.id, {
			last_status: "ok",
			last_checked_at: new Date().toISOString(),
		});
		return c.json({ tools, status: "ok" });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		await r.mcpServers.update(server.id, {
			last_status: `error: ${message}`,
			last_checked_at: new Date().toISOString(),
		});
		return c.json({ tools: [], status: "error", error: message });
	}
});

/* ------------------------------ SkillHub ----------------------------- */

interface HubEntry {
	id: string;
	name: string;
	description?: string;
	url: string;
	author?: string;
	tags?: string[];
}

async function loadHub(env: import("../env").AppEnv): Promise<HubEntry[]> {
	if (!env.SKILLHUB_INDEX) return [];
	const res = await fetch(env.SKILLHUB_INDEX);
	if (!res.ok) throw new Error(`SkillHub 索引不可用：${res.status}`);
	const data = (await res.json()) as HubEntry[] | { items?: HubEntry[] };
	return Array.isArray(data) ? data : (data.items ?? []);
}

skillsRoutes.get("/hub", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const q = (c.req.query("q") ?? "").toLowerCase();
	try {
		const entries = await loadHub(c.env);
		const filtered = q
			? entries.filter(
					(e) =>
						e.name.toLowerCase().includes(q) ||
						(e.description ?? "").toLowerCase().includes(q) ||
						(e.tags ?? []).some((t) => t.toLowerCase().includes(q)),
				)
			: entries;
		return c.json({ entries: filtered, configured: Boolean(c.env.SKILLHUB_INDEX) });
	} catch (err) {
		return c.json({
			entries: [],
			configured: true,
			error: err instanceof Error ? err.message : String(err),
		});
	}
});

skillsRoutes.post("/hub/install", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { id?: string; url?: string; name?: string };
	const entries = await loadHub(c.env);
	const entry = entries.find((e) => e.id === body.id && (!body.url || e.url === body.url));
	if (!entry) throw notFound("请选择管理员配置的 SkillHub 目录条目");
	const source = URL.parse(entry.url);
	if (!source || source.protocol !== "https:" || source.username || source.password) throw badRequest("无效的技能来源");
	const res = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(10000) });
	if (!res.ok) throw badRequest(`下载技能失败：${res.status}`);
	const content = await res.text();
	const skill = await repo(c.env).skills.create({
		owner_id: user.id,
		name: entry.name,
		description: entry.description,
		content,
		source: "skillhub",
	});
	return c.json({ skill });
});
