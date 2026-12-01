/**
 * 管理员路由：/api/admin/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAdmin, requireAuth } from "../middleware/auth";
import { badRequest, notFound, unauthorized } from "../lib/api-error";
import { encryptSecret, randomHex } from "../lib/crypto";
import { toPublicUser } from "../services/auth";

export const adminRoutes = new Hono<HonoApp>();

adminRoutes.use("*", requireAuth, requireAdmin);

/* ------------------------------- 概览 ------------------------------- */

adminRoutes.get("/stats", async (c) => {
	const r = repo(c.env);
	const [users, usage, models, channels, keys, activeSubsCount] = await Promise.all([
		r.users.list({ limit: 1000 }),
		r.usageLogs.aggregateAll(),
		r.models.listAll(),
		r.channels.listAll(),
		r.apiKeys.listAll(),
		r.subscriptions.countActive(),
	]);
	const now = new Date();
	const dayAgo = new Date(now.getTime() - 86400_000).toISOString();
	return c.json({
		counts: {
			users: users.length,
			admins: users.filter((u) => u.role === "admin").length,
			active_users: users.filter((u) => u.status === "active").length,
			models: models.length,
			enabled_models: models.filter((m) => m.enabled === 1).length,
			channels: channels.length,
			active_channels: channels.filter((ch) => ch.status === "active").length,
			api_keys: keys.length,
			active_subscriptions: activeSubsCount,
		},
		total_balance_micros: users.reduce((acc, u) => acc + u.balance_micros, 0),
		usage: { ...usage, since: dayAgo },
	});
});

/* ------------------------------- 用户 ------------------------------- */

adminRoutes.get("/users", async (c) => {
	const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
	const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
	const role = c.req.query("role") ?? undefined;
	const status = c.req.query("status") ?? undefined;
	const keyword = c.req.query("keyword") ?? undefined;
	const users = await repo(c.env).users.list({ limit, offset, role, status, keyword });
	return c.json({ users: users.map(toPublicUser) });
});

adminRoutes.patch("/users/:id", async (c) => {
	const body = (await c.req.json()) as {
		role?: "user" | "admin";
		status?: "active" | "suspended" | "banned";
		group_id?: string | null;
		avatar?: string;
	};
	const r = repo(c.env);
	const user = await r.users.findById(c.req.param("id"));
	if (!user) throw notFound("用户不存在");
	const updated = await r.users.update(user.id, {
		...(body.role ? { role: body.role } : {}),
		...(body.status ? { status: body.status } : {}),
		...(body.group_id !== undefined ? { group_id: body.group_id } : {}),
		...(body.avatar !== undefined ? { avatar: body.avatar } : {}),
	});
	return c.json({ user: toPublicUser(updated) });
});

adminRoutes.post("/users/:id/adjust-balance", async (c) => {
	const body = (await c.req.json()) as { amount_micros?: number; notes?: string };
	const amount = Number(body.amount_micros ?? NaN);
	if (!Number.isFinite(amount) || amount === 0) throw badRequest("amount_micros 无效");
	const r = repo(c.env);
	const user = await r.users.findById(c.req.param("id"));
	if (!user) throw notFound("用户不存在");
	const before = user.balance_micros;
	const updated = await r.users.adjustBalance(user.id, Math.round(amount));
	await r.ledger.create({
		user_id: user.id,
		entry_type: "manual_adjust",
		amount_micros: Math.round(amount),
		balance_before_micros: before,
		balance_after_micros: before + Math.round(amount),
		notes: body.notes ?? "管理员调整",
	});
	return c.json({ user: toPublicUser(updated) });
});

adminRoutes.delete("/users/:id", async (c) => {
	const me = c.get("user");
	const target = c.req.param("id");
	if (me?.id === target) throw badRequest("不能删除自己");
	await repo(c.env).users.delete(target);
	return c.json({ ok: true });
});

/* ------------------------------- 渠道 ------------------------------- */

adminRoutes.get("/channels", async (c) => {
	const channels = await repo(c.env).channels.listAll();
	return c.json({
		channels: channels.map((ch) => ({ ...ch, api_key_encrypted: "***" })),
	});
});

adminRoutes.post("/channels", async (c) => {
	const body = (await c.req.json()) as {
		name?: string;
		type?: string;
		base_url?: string;
		api_key?: string;
		weight?: number;
		supported_models?: string[];
	};
	if (!body.name || !body.base_url || !body.api_key) {
		throw badRequest("name / base_url / api_key 必填");
	}
	const encrypted = await encryptSecret(body.api_key, c.env.ENCRYPTION_KEY);
	const channel = await repo(c.env).channels.create({
		name: body.name,
		type: body.type ?? "openai",
		base_url: body.base_url,
		api_key_encrypted: encrypted,
		weight: body.weight ?? 100,
		status: "active",
		supported_models: JSON.stringify(body.supported_models ?? []),
		error_message: null,
		tested_at: null,
		cooldown_until: null,
	});
	return c.json({ channel: { ...channel, api_key_encrypted: "***" } });
});

adminRoutes.patch("/channels/:id", async (c) => {
	const body = (await c.req.json()) as {
		name?: string;
		type?: string;
		base_url?: string;
		api_key?: string;
		weight?: number;
		status?: "active" | "paused" | "error";
		supported_models?: string[];
	};
	const patch: Record<string, unknown> = { ...body };
	delete patch.api_key;
	if (body.api_key) {
		patch.api_key_encrypted = await encryptSecret(body.api_key, c.env.ENCRYPTION_KEY);
	}
	if (body.supported_models) {
		patch.supported_models = JSON.stringify(body.supported_models);
	}
	const channel = await repo(c.env).channels.update(c.req.param("id"), patch);
	return c.json({ channel: { ...channel, api_key_encrypted: "***" } });
});

adminRoutes.delete("/channels/:id", async (c) => {
	await repo(c.env).channels.delete(c.req.param("id"));
	return c.json({ ok: true });
});

adminRoutes.post("/channels/:id/test", async (c) => {
	const r = repo(c.env);
	const channel = await r.channels.findById(c.req.param("id"));
	if (!channel) throw notFound("渠道不存在");
	const { decryptSecret } = await import("../lib/crypto");
	const apiKey = await decryptSecret(channel.api_key_encrypted, c.env.ENCRYPTION_KEY);
	const start = Date.now();
	try {
		const res = await fetch(`${channel.base_url.replace(/\/+$/, "")}/models`, {
			headers: { authorization: `Bearer ${apiKey}` },
		});
		const ok = res.ok;
		await r.channels.update(channel.id, {
			status: ok ? "active" : "error",
			error_message: ok ? null : `HTTP ${res.status}`,
			tested_at: new Date().toISOString(),
		});
		return c.json({ ok, status: res.status, latency_ms: Date.now() - start });
	} catch (err) {
		const message = err instanceof Error ? err.message : "未知错误";
		await r.channels.update(channel.id, {
			status: "error",
			error_message: message,
			tested_at: new Date().toISOString(),
		});
		return c.json({ ok: false, error: message, latency_ms: Date.now() - start });
	}
});

/* ------------------------------- 模型 ------------------------------- */

adminRoutes.get("/models", async (c) => {
	return c.json({ models: await repo(c.env).models.listAll() });
});

adminRoutes.post("/models", async (c) => {
	const body = (await c.req.json()) as {
		name?: string;
		display_name?: string;
		channel_id?: string;
		capabilities?: Record<string, boolean>;
		input_price_per_m_tokens?: number;
		output_price_per_m_tokens?: number;
		per_request_price?: number | null;
		enabled?: boolean;
	};
	if (!body.name || !body.channel_id) throw badRequest("name / channel_id 必填");
	const model = await repo(c.env).models.create({
		name: body.name,
		display_name: body.display_name ?? body.name,
		channel_id: body.channel_id,
		capabilities: JSON.stringify(body.capabilities ?? { chat: true }),
		input_price_per_m_tokens: Math.round(body.input_price_per_m_tokens ?? 0),
		output_price_per_m_tokens: Math.round(body.output_price_per_m_tokens ?? 0),
		per_request_price:
			body.per_request_price == null ? null : Math.round(body.per_request_price),
		enabled: body.enabled === false ? 0 : 1,
	});
	return c.json({ model });
});

adminRoutes.patch("/models/:id", async (c) => {
	const body = (await c.req.json()) as Record<string, unknown> & {
		capabilities?: Record<string, boolean>;
		enabled?: boolean;
	};
	const patch: Record<string, unknown> = { ...body };
	if (body.capabilities) patch.capabilities = JSON.stringify(body.capabilities);
	if (body.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;
	const model = await repo(c.env).models.update(c.req.param("id"), patch);
	return c.json({ model });
});

adminRoutes.delete("/models/:id", async (c) => {
	await repo(c.env).models.delete(c.req.param("id"));
	return c.json({ ok: true });
});

/* ------------------------------- 分组 ------------------------------- */

adminRoutes.get("/groups", async (c) => {
	return c.json({ groups: await repo(c.env).groups.listAll() });
});

adminRoutes.post("/groups", async (c) => {
	const body = (await c.req.json()) as {
		id?: string;
		name?: string;
		rate_multiplier?: number;
		available_models?: string[];
	};
	if (!body.name) throw badRequest("name 必填");
	const group = await repo(c.env).groups.upsert({
		id: body.id,
		name: body.name,
		rate_multiplier: body.rate_multiplier ?? 1,
		available_models: body.available_models ? JSON.stringify(body.available_models) : null,
	});
	return c.json({ group });
});

adminRoutes.delete("/groups/:id", async (c) => {
	await repo(c.env).groups.delete(c.req.param("id"));
	return c.json({ ok: true });
});

/* ------------------------------- 套餐 ------------------------------- */

adminRoutes.get("/plans", async (c) => {
	return c.json({ plans: await repo(c.env).plans.listAll() });
});

adminRoutes.post("/plans", async (c) => {
	const body = (await c.req.json()) as {
		name?: string;
		price_micros?: number;
		period_days?: number;
		included_quota_micros?: number;
		available_models?: string[];
		available_groups?: string[];
	};
	if (!body.name) throw badRequest("name 必填");
	const plan = await repo(c.env).plans.create({
		name: body.name,
		price_micros: Math.round(body.price_micros ?? 0),
		period_days: body.period_days ?? 30,
		included_quota_micros: Math.round(body.included_quota_micros ?? 0),
		available_models: body.available_models ? JSON.stringify(body.available_models) : null,
		available_groups: body.available_groups ? JSON.stringify(body.available_groups) : null,
	});
	return c.json({ plan });
});

adminRoutes.patch("/plans/:id", async (c) => {
	const body = (await c.req.json()) as Record<string, unknown> & {
		available_models?: string[];
		available_groups?: string[];
	};
	const patch: Record<string, unknown> = { ...body };
	if (body.available_models) patch.available_models = JSON.stringify(body.available_models);
	if (body.available_groups) patch.available_groups = JSON.stringify(body.available_groups);
	const plan = await repo(c.env).plans.update(c.req.param("id"), patch);
	return c.json({ plan });
});

adminRoutes.delete("/plans/:id", async (c) => {
	await repo(c.env).plans.delete(c.req.param("id"));
	return c.json({ ok: true });
});

/* ------------------------------ 兑换码 ------------------------------ */

adminRoutes.get("/redeem-codes", async (c) => {
	return c.json({ codes: await repo(c.env).redeemCodes.listAll() });
});

adminRoutes.post("/redeem-codes", async (c) => {
	const body = (await c.req.json()) as {
		code?: string;
		code_type?: "quota" | "plan";
		value_micros?: number;
		plan_id?: string;
		max_uses?: number | null;
		count?: number;
		expires_at?: string;
	};
	const type = body.code_type ?? "quota";
	const count = Math.min(Math.max(body.count ?? 1, 1), 100);
	const r = repo(c.env);
	const codes: string[] = [];
	for (let i = 0; i < count; i++) {
		const code = (body.code ?? randomHex(8)).toUpperCase().slice(0, 32);
		await r.redeemCodes.create({
			code,
			code_type: type,
			value_micros: body.value_micros ?? null,
			plan_id: body.plan_id ?? null,
			max_uses: body.max_uses ?? null,
			expires_at: body.expires_at ?? null,
		});
		codes.push(code);
	}
	return c.json({ codes });
});

adminRoutes.patch("/redeem-codes/:id", async (c) => {
	const body = (await c.req.json()) as { status?: "active" | "expired" | "disabled" };
	const code = await repo(c.env).redeemCodes.update(c.req.param("id"), body);
	return c.json({ code });
});

/* ------------------------------ 用量 ------------------------------ */

adminRoutes.get("/usage", async (c) => {
	const limit = Math.min(Number(c.req.query("limit") ?? 100) || 100, 500);
	const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
	return c.json({ logs: await repo(c.env).usageLogs.listAll({ limit, offset }) });
});

adminRoutes.get("/api-keys", async (c) => {
	const keys = await repo(c.env).apiKeys.listAll();
	return c.json({
		keys: keys.map((k) => ({ ...k, key_hash: undefined })),
	});
});

adminRoutes.delete("/api-keys/:id", async (c) => {
	await repo(c.env).apiKeys.delete(c.req.param("id"));
	return c.json({ ok: true });
});

/* ------------------------------ 设置 ------------------------------ */

adminRoutes.get("/settings", async (c) => {
	const settings = await repo(c.env).settings.all();
	return c.json({ settings: Object.fromEntries(settings.map((s) => [s.key, s.value])) });
});

adminRoutes.put("/settings", async (c) => {
	const body = (await c.req.json()) as Record<string, string>;
	const r = repo(c.env);
	for (const [key, value] of Object.entries(body)) {
		await r.settings.set(key, String(value));
	}
	return c.json({ ok: true });
});
