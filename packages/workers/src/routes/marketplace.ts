import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { marketDatabase, approveMarketplaceEntry, findMarketplaceEntry, listMarketplace, listMarketplaceInstalls, type MarketplaceEntry } from "../services/marketplace";

export const marketplaceRoutes = new Hono<HonoApp>();
const safe = (e: MarketplaceEntry) => ({ id: e.id, kind: e.kind, name: e.name, description: e.description, version: e.version, publisher: e.publisher, license: e.license, permissions: e.permissions });

marketplaceRoutes.post("/approve", async (c) => {
	const user = c.get("user"); if (!user) throw unauthorized(); if (user.role !== "admin") throw forbidden("需要管理员权限");
	const body = await c.req.json<{ id?: string; version?: string; kind?: MarketplaceEntry["kind"]; name?: string; description?: string; publisher?: string; source_url?: string; source_repo?: string; license?: string; permissions?: string[]; metadata?: Record<string, unknown>; content?: string }>();
	if (!body.id || !body.version || !body.name || !body.source_url || !body.kind) throw badRequest("id、version、name、source_url 与 kind 必填");
	try { await approveMarketplaceEntry(c.env, { id: body.id, version: body.version, kind: body.kind, name: body.name, description: body.description ?? "", publisher: body.publisher ?? "", source_url: body.source_url, source_repo: body.source_repo ?? "", license: body.license ?? "", permissions: body.permissions ?? [], metadata: body.metadata ?? {}, content: body.content ?? "" }); }
	catch (e) { throw badRequest(e instanceof Error ? e.message : "无效市场条目"); }
	return c.json({ ok: true, id: body.id, version: body.version });
});

marketplaceRoutes.get("/", async (c) => {
	const user = c.get("user"); if (!user) throw unauthorized();
	const entries = await listMarketplace(c.env, c.req.query("kind") || undefined);
	const installs = await listMarketplaceInstalls(c.env, user.id);
	return c.json({ entries: entries.map((e) => { const i = installs.find((x) => x.entry_id === e.id && x.version === e.version); return { ...safe(e), ...(i ? { install_id: i.id, enabled: !!i.enabled } : {}) }; }) });
});

marketplaceRoutes.post("/install", async (c) => {
	const user = c.get("user"); if (!user) throw unauthorized();
	const body = await c.req.json<{ id?: string; version?: string; confirm?: boolean }>();
	if (!body.id || !body.version) throw badRequest("id 与 version 必填"); if (body.confirm !== true) throw badRequest("安装前必须明确 confirm=true");
	const entry = await findMarketplaceEntry(c.env, body.id, body.version); if (!entry) throw notFound("已批准的市场版本不存在");
	const db = marketDatabase(c.env);
	const timestamp = new Date().toISOString();
	const prefix = `marketplace:${entry.id}@`;
	const statements = [
		db.prepare(`INSERT INTO marketplace_installs (id,user_id,entry_id,version,enabled,installed_at) VALUES (?,?,?,?,1,?)
			ON CONFLICT(user_id,entry_id) DO UPDATE SET version=excluded.version,enabled=1,installed_at=excluded.installed_at RETURNING id`)
			.bind(crypto.randomUUID(), user.id, entry.id, entry.version, timestamp),
		db.prepare("DELETE FROM skills WHERE owner_id=? AND substr(source,1,length(CAST(? AS TEXT)))=?").bind(user.id, prefix, prefix),
	];
	const skillId = entry.kind === "skill" ? `skill_${crypto.randomUUID()}` : undefined;
	if (skillId) statements.push(db.prepare(`INSERT INTO skills (id,owner_id,name,description,content,source,enabled,created_at,updated_at)
		VALUES (?,?,?,?,?,?,1,?,?)`).bind(skillId, user.id, entry.name, entry.description, entry.content, prefix + entry.version, timestamp, timestamp));
	const [installed] = await db.batch(statements);
	const capability = skillId ? undefined : entry.kind === "plugin" ? "declarative metadata only; executable code is not run" : "declarative configuration only";
	return c.json({ ok: true, install_id: installed.results[0].id, kind: entry.kind, version: entry.version, installed: safe(entry), skill_id: skillId, capability }, 201);
});

marketplaceRoutes.patch("/install/:id", async (c) => {
	const user = c.get("user"); if (!user) throw unauthorized(); const body = await c.req.json<{enabled?:boolean}>();
	if (typeof body.enabled !== "boolean") throw badRequest("enabled 必須為 boolean");
	const install = await marketDatabase(c.env).prepare("SELECT entry_id,version FROM marketplace_installs WHERE id=? AND user_id=?").bind(c.req.param("id"),user.id).first<{entry_id:string;version:string}>();
	if (!install) throw notFound("市场安装不存在"); const entry = await findMarketplaceEntry(c.env,install.entry_id,install.version); if (!entry) throw notFound("市场版本不存在");
	const db = marketDatabase(c.env);
	const enabled = body.enabled ? 1 : 0;
	const source = `marketplace:${entry.id}@${entry.version}`;
	const updates = [db.prepare(`UPDATE marketplace_installs SET enabled=? WHERE id=? AND user_id=? AND version=?
		AND (? <> 'skill' OR EXISTS (SELECT 1 FROM skills WHERE owner_id=? AND source=?))`)
		.bind(enabled, c.req.param("id"), user.id, install.version, entry.kind, user.id, source)];
	if (entry.kind === "skill") {
		updates.push(db.prepare(`UPDATE skills SET enabled=?,updated_at=? WHERE owner_id=? AND source=?
			AND EXISTS (SELECT 1 FROM marketplace_installs WHERE id=? AND user_id=? AND version=?)`)
			.bind(enabled, new Date().toISOString(), user.id, source, c.req.param("id"), user.id, install.version));
	}
	const [updated] = await db.batch(updates);
	if (!updated.meta.changes) throw notFound("安装已变更或技能不存在");
	return c.json({ ok: true, enabled: body.enabled });
});

marketplaceRoutes.delete("/install/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const db = marketDatabase(c.env);
	const id = c.req.param("id");
	const [, removed] = await db.batch([
		db.prepare(`DELETE FROM skills WHERE owner_id=? AND source=(
			SELECT 'marketplace:' || entry_id || '@' || version FROM marketplace_installs WHERE id=? AND user_id=?)`)
			.bind(user.id, id, user.id),
		db.prepare("DELETE FROM marketplace_installs WHERE id=? AND user_id=?").bind(id, user.id),
	]);
	if (!removed.meta.changes) throw notFound("市场安装不存在");
	return c.json({ ok: true });
});
