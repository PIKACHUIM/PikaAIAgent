/**
 * 用户自助路由：/api/user/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAdmin, requireAuth } from "../middleware/auth";
import { badRequest, notFound, unauthorized } from "../lib/api-error";
import { generateApiKey, sha256Hex } from "../lib/crypto";
import { hashPassword, verifyPassword } from "../lib/password";
import { toPublicUser } from "../services/auth";
import { getRateMultiplier } from "../services/billing";
import { previewCost, type BudgetScope } from "../services/budget";

export const userRoutes = new Hono<HonoApp>();

userRoutes.use("*", requireAuth);

userRoutes.post("/cost-preview", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json().catch(() => null)) as {
		model?: unknown;
		message?: unknown;
		max_output_tokens?: unknown;
		workspace_id?: unknown;
		session_id?: unknown;
	} | null;
	if (!body || typeof body.model !== "string" || !body.model.trim()) throw badRequest("model 必须是模型名称");
	if (typeof body.message !== "string" || !body.message.trim()) throw badRequest("message 不能为空");
	if (body.workspace_id != null && (typeof body.workspace_id !== "string" || body.workspace_id.length > 128)) throw badRequest("workspace_id 无效");
	if (body.session_id != null && (typeof body.session_id !== "string" || body.session_id.length > 128)) throw badRequest("session_id 无效");
	if (body.max_output_tokens != null && (typeof body.max_output_tokens !== "number" || !Number.isSafeInteger(body.max_output_tokens))) throw badRequest("max_output_tokens 必须是整数");
	const r = repo(c.env);
	const model = await r.models.findByName(body.model.trim());
	if (!model) throw notFound("模型不存在");
	const result = await previewCost(c.env, {
		user,
		model,
		message: body.message,
		maxOutputTokens: body.max_output_tokens as number | undefined,
		apiKeyId: c.get("apiKeyId"),
		workspaceId: body.workspace_id as string | undefined,
		sessionId: body.session_id as string | undefined,
		baseMultiplier: await getRateMultiplier(c.env, user),
	});
	return c.json(result);
});

userRoutes.get("/budgets", requireAdmin, async (c) => c.json({ budgets: await repo(c.env).budgetLimits.list() }));

userRoutes.put("/budgets", requireAdmin, async (c) => {
	const admin = c.get("user");
	if (!admin) throw unauthorized();
	const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.scope !== "string" || typeof body.subject_id !== "string") throw badRequest("scope 和 subject_id 必填");
	const scopes: BudgetScope[] = ["organization", "user", "api_key", "api_key_model", "model", "workspace", "session"];
	if (!scopes.includes(body.scope as BudgetScope)) throw badRequest("预算 scope 无效");
	const scope = body.scope as BudgetScope;
	const subject = body.subject_id.trim();
	const modelName = typeof body.model === "string" ? body.model.trim() : null;
	let subjectId = subject;
	const r = repo(c.env);
	if (scope === "organization" && subject !== "default") throw badRequest("组织 subject_id 必须为 default");
	if (scope === "user" && !(await r.users.findById(subject))) throw notFound("用户不存在");
	if (scope === "api_key" && !(await r.apiKeys.findQuota(subject))) throw notFound("API Key 不存在");
	if (scope === "model" && (!(await r.models.findByName(subject)) || modelName && modelName !== subject)) throw notFound("模型不存在");
	if (scope === "workspace" && !(await r.workspaces.findById(subject))) throw notFound("工作区不存在");
	if (scope === "session" && !(await r.conversations.findById(subject))) throw notFound("会话不存在");
	if (scope === "api_key_model") {
		if (!modelName || !(await r.apiKeys.findQuota(subject)) || !(await r.models.findByName(modelName))) throw badRequest("API Key-模型预算需要有效的 subject_id 和 model");
		subjectId = `${subject}:${modelName}`;
	}
	const asInt = (name: string): number | null => {
		const value = body[name];
		if (value == null) return null;
		if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw badRequest(`${name} 必须为非负整数`);
		return value;
	};
	const rateMultiplier = body.rate_multiplier ?? 1;
	if (typeof rateMultiplier !== "number" || !Number.isFinite(rateMultiplier) || rateMultiplier < 0 || rateMultiplier > 1000) throw badRequest("rate_multiplier 无效");
	const asList = (name: string): string | null => {
		const value = body[name];
		if (value == null) return null;
		if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length > 256)) throw badRequest(`${name} 必须是字符串数组`);
		return JSON.stringify(value);
	};
	const windowSeconds = asInt("window_seconds");
	if (windowSeconds === 0) throw badRequest("window_seconds 必须大于 0");
	const id = `budget:${scope}:${subjectId}:${modelName ?? "*"}`;
	const budget = await r.budgetLimits.upsert({
		id,
		scope,
		subject_id: subjectId,
		model: modelName,
		limit_micros: asInt("limit_micros"),
		max_request_micros: asInt("max_request_micros"),
		max_requests: asInt("max_requests"),
		max_tokens: asInt("max_tokens"),
		max_concurrency: asInt("max_concurrency"),
		window_seconds: windowSeconds,
		rate_multiplier: rateMultiplier,
		allowed_models: asList("allowed_models"),
		allowed_providers: asList("allowed_providers"),
		revision: crypto.randomUUID(),
		updated_by: admin.id,
	});
	return c.json({ budget });
});

userRoutes.delete("/budgets/:id", requireAdmin, async (c) => {
	await repo(c.env).budgetLimits.delete(c.req.param("id"));
	return c.json({ ok: true });
});

userRoutes.get("/me", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const subs = await r.subscriptions.listActiveByUser(user.id);
	const multiplier = await getRateMultiplier(c.env, user);
	return c.json({
		user: toPublicUser(user),
		rate_multiplier: multiplier,
		subscriptions: subs.map((s) => ({
			id: s.id,
			plan_id: s.plan_id,
			expires_at: s.expires_at,
			remaining_quota_micros: s.remaining_quota_micros,
		})),
	});
});

userRoutes.patch("/me", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		username?: string;
		avatar?: string;
		current_password?: string;
		new_password?: string;
	};
	const r = repo(c.env);
	const patch: Partial<import("../db/types").User> = {};

	if (body.username) {
		if (body.username.length < 2 || body.username.length > 32) {
			throw badRequest("用户名长度需为 2-32");
		}
		const exists = await r.users.findByUsername(body.username);
		if (exists && exists.id !== user.id) throw badRequest("用户名已被占用");
		patch.username = body.username;
	}
	if (typeof body.avatar === "string") patch.avatar = body.avatar;
	if (body.new_password) {
		if (body.new_password.length < 8) throw badRequest("密码至少 8 位");
		if (!body.current_password || !verifyPassword(body.current_password, user.password)) {
			throw badRequest("当前密码不正确");
		}
		patch.password = hashPassword(body.new_password);
	}

	const updated = await r.users.update(user.id, patch);
	return c.json({ user: toPublicUser(updated) });
});

userRoutes.get("/usage", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const days = Math.min(Number(c.req.query("days") ?? 30) || 30, 365);
	const since = new Date(Date.now() - days * 86400_000).toISOString();
	const r = repo(c.env);
	const [summary, logs] = await Promise.all([
		r.usageLogs.aggregateByUser(user.id, since),
		r.usageLogs.listByUser(user.id, { limit: 100, since }),
	]);
	return c.json({ summary, logs });
});

userRoutes.get("/ledger", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
	const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
	return c.json({ entries: await repo(c.env).ledger.listByUser(user.id, { limit, offset }) });
});

userRoutes.get("/subscriptions", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const [subs, plans] = await Promise.all([
		r.subscriptions.listActiveByUser(user.id),
		r.plans.listAll(),
	]);
	return c.json({ subscriptions: subs, plans });
});

userRoutes.post("/redeem", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { code?: string };
	if (!body.code) throw badRequest("请输入兑换码");
	const r = repo(c.env);
	const rc = await r.redeemCodes.findByCode(body.code.trim());
	if (!rc) throw notFound("兑换码不存在");
	if (rc.status !== "active") throw badRequest("兑换码不可用");
	if (rc.expires_at && rc.expires_at < new Date().toISOString()) {
		throw badRequest("兑换码已过期");
	}
	if (rc.max_uses != null && rc.uses >= rc.max_uses) throw badRequest("兑换码已用完");

	if (rc.code_type === "quota") {
		const amount = rc.value_micros ?? 0;
		const before = user.balance_micros;
		await r.users.adjustBalance(user.id, amount);
		await r.ledger.create({
			user_id: user.id,
			entry_type: "purchase",
			amount_micros: amount,
			balance_before_micros: before,
			balance_after_micros: before + amount,
			reference_id: rc.id,
			notes: `兑换码 ${rc.code} 充值`,
		});
	} else if (rc.code_type === "plan" && rc.plan_id) {
		const plan = await r.plans.findById(rc.plan_id);
		if (!plan) throw notFound("套餐不存在");
		const startedAt = new Date();
		const expiresAt = new Date(
			startedAt.getTime() + plan.period_days * 86400_000,
		).toISOString();
		await r.subscriptions.create({
			user_id: user.id,
			plan_id: plan.id,
			started_at: startedAt.toISOString(),
			expires_at: expiresAt,
			remaining_quota_micros: plan.included_quota_micros,
		});
	}

	await r.redeemCodes.incrementUses(rc.id);
	if (rc.max_uses != null && rc.uses + 1 >= rc.max_uses) {
		await r.redeemCodes.update(rc.id, { status: "expired" });
	}

	const fresh = await r.users.findById(user.id);
	return c.json({ ok: true, user: fresh ? toPublicUser(fresh) : null });
});

/** 客户端可用的模型列表（含倍率后的价格） */
userRoutes.get("/models", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const [models, group] = await Promise.all([
		r.models.listAll(true),
		user.group_id ? r.groups.findById(user.group_id) : Promise.resolve(null),
	]);
	let allowed: string[] | null = null;
	if (group?.available_models) {
		try {
			allowed = JSON.parse(group.available_models) as string[];
		} catch {
			allowed = null;
		}
	}
	const multiplier = group?.rate_multiplier ?? 1;
	const data = models
		.filter((m) => !allowed || allowed.includes(m.name))
		.map((m) => {
			let capabilities: Record<string, boolean> = { chat: true };
			try {
				capabilities = JSON.parse(m.capabilities) as Record<string, boolean>;
			} catch {
				/* ignore */
			}
			return {
				id: m.id,
				name: m.name,
				display_name: m.display_name,
				capabilities,
				rate_multiplier: multiplier,
				input_price_per_m_tokens_micros: Math.round(
					m.input_price_per_m_tokens * multiplier,
				),
				output_price_per_m_tokens_micros: Math.round(
					m.output_price_per_m_tokens * multiplier,
				),
				per_request_price_micros:
					m.per_request_price == null
						? null
						: Math.round(m.per_request_price * multiplier),
			};
		});
	return c.json({ models: data, rate_multiplier: multiplier });
});

/* ------------------------------ API Keys ------------------------------ */

userRoutes.get("/api-keys", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const keys = await repo(c.env).apiKeys.listByUser(user.id);
	return c.json({
		keys: keys.map((k) => ({
			id: k.id,
			name: k.name,
			prefix: k.key_prefix,
			status: k.status,
			quota_micros: k.quota_micros,
			expires_at: k.expires_at,
			last_used_at: k.last_used_at,
			created_at: k.created_at,
		})),
	});
});

userRoutes.post("/api-keys", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		name?: string;
		quota_micros?: number;
		expires_in_days?: number;
	};
	const name = (body.name ?? "").trim() || "默认密钥";
	const { key, prefix } = generateApiKey();
	const hash = await sha256Hex(key);
	const expiresAt = body.expires_in_days
		? new Date(Date.now() + body.expires_in_days * 86400_000).toISOString()
		: null;
	const created = await repo(c.env).apiKeys.create({
		user_id: user.id,
		key_prefix: prefix,
		key_hash: hash,
		name,
		quota_micros: body.quota_micros ?? null,
		expires_at: expiresAt,
	});
	return c.json({
		id: created.id,
		name: created.name,
		key,
		prefix,
		created_at: created.created_at,
	});
});

userRoutes.delete("/api-keys/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const id = c.req.param("id");
	const r = repo(c.env);
	const keys = await r.apiKeys.listByUser(user.id);
	const key = keys.find((k) => k.id === id) ?? null;
	if (!key) throw notFound("密钥不存在");
	await r.apiKeys.delete(id);
	return c.json({ ok: true });
});
