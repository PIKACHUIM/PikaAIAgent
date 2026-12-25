/** Server-side budget policy, request holds and cost previews. */

import { CompiledQuery } from "kysely";
import { getDb } from "../db";
import type { AppEnv } from "../env";
import type { BudgetLimit, BudgetUsage, Model, User } from "../db/types";
import { repo } from "../middleware/auth";
import { ApiError, badRequest, forbidden, insufficientBalance } from "../lib/api-error";
import { computeCostMicros, estimateTokens } from "./pricing";

export type BudgetScope = BudgetLimit["scope"];
export interface BudgetRequest {
	requestId: string;
	user: User;
	model: Model;
	promptTokens: number;
	maxOutputTokens: number;
	apiKeyId?: string | null;
	workspaceId?: string | null;
	sessionId?: string | null;
	capability?: "chat" | "image" | "video";
	baseMultiplier?: number;
}

export interface BudgetReservation extends BudgetRequest {
	rateMultiplier: number;
	/** Provider/channel IDs permitted for upstream failover by all matching limits. */
	allowedChannelIds?: string[];
}

export interface BudgetLimitView {
	scope: BudgetScope;
	subject_id: string;
	model: string | null;
	remaining_micros: number | null;
	limit_micros: number | null;
	max_request_micros: number | null;
	max_requests: number | null;
	max_tokens: number | null;
	max_concurrency: number | null;
	window_seconds: number | null;
}

export interface BudgetDecision {
	decision: "allow" | "reject";
	reason: string | null;
	remaining_micros: number | null;
	limits: BudgetLimitView[];
}

const ORGANIZATION_ID = "default";

const HOLD_MS = 10 * 60_000;
const MAX_OUTPUT_TOKENS = 16_384;

function jsonList(raw: string | null): string[] | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
	} catch {
		return [];
	}
}

function scopeRows(p: BudgetRequest): Array<{ scope: BudgetScope; subject_id: string; model: string | null }> {
	const rows: Array<{ scope: BudgetScope; subject_id: string; model: string | null }> = [
		{ scope: "organization", subject_id: ORGANIZATION_ID, model: null },
		{ scope: "user", subject_id: p.user.id, model: null },
		{ scope: "model", subject_id: p.model.name, model: p.model.name },
	];
	if (p.apiKeyId) {
		rows.push({ scope: "api_key", subject_id: p.apiKeyId, model: null });
		rows.push({ scope: "api_key_model", subject_id: `${p.apiKeyId}:${p.model.name}`, model: p.model.name });
	}
	if (p.workspaceId) rows.push({ scope: "workspace", subject_id: p.workspaceId, model: null });
	if (p.sessionId) rows.push({ scope: "session", subject_id: p.sessionId, model: null });
	return rows;
}

function matchingLimits(all: BudgetLimit[], p: BudgetRequest): BudgetLimit[] {
	const keys = new Set(scopeRows(p).map((x) => `${x.scope}:${x.subject_id}`));
	return all.filter((limit) => keys.has(`${limit.scope}:${limit.subject_id}`) && (!limit.model || limit.model === p.model.name));
}

function finiteAmount(value: number | null | undefined): number | null {
	return value == null ? null : Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function usageMatches(key: { scope: BudgetScope }, p: BudgetRequest, usage: BudgetUsage[], nowMs: number, windowSeconds?: number | null): BudgetUsage[] {
	const start = windowSeconds ? nowMs - windowSeconds * 1000 : null;
	return usage.filter((u) => {
		if (start != null && u.at_ms < start) return false;
		if (key.scope === "organization") return true;
		if (key.scope === "user") return u.user_id === p.user.id;
		if (key.scope === "api_key") return u.api_key_id === p.apiKeyId;
		if (key.scope === "api_key_model") return u.api_key_id === p.apiKeyId && u.model === p.model.name;
		if (key.scope === "model") return u.model === p.model.name;
		if (key.scope === "workspace") return u.workspace_id === p.workspaceId;
		return u.session_id === p.sessionId;
	});
}

function decisionFor(
	limits: BudgetLimit[],
	usage: BudgetUsage[],
	p: BudgetRequest,
	requestedMicros: number,
	nowMs = Date.now(),
): BudgetDecision {
	const rows = scopeRows(p);
	const held = usage.filter((u) => u.expires_ms == null || u.expires_ms > nowMs);
	const views: BudgetLimitView[] = [];
	let minRemaining: number | null = null;
	let reason: string | null = null;
	let multiplier = p.baseMultiplier ?? 1;
	for (const limit of limits) {
		const key = rows.find((x) => x.scope === limit.scope && x.subject_id === limit.subject_id);
		if (!key) continue;
		const relevant = usageMatches(key, p, held, nowMs, limit.window_seconds);
		const spent = relevant.reduce((sum, u) => sum + u.cost_micros, 0);
		const usedTokens = relevant.reduce((sum, u) => sum + u.tokens, 0);
		const requests = relevant.length;
		const concurrency = relevant.filter((u) => u.expires_ms != null && u.expires_ms > nowMs).length;
		const remaining = finiteAmount(limit.limit_micros) == null ? null : Math.max(0, limit.limit_micros! - spent);
		if (remaining != null) {
			minRemaining = minRemaining == null ? remaining : Math.min(minRemaining, remaining);
			if (spent + requestedMicros > limit.limit_micros!) reason ??= `${limit.scope} 预算不足`;
		}
		if (limit.max_request_micros != null && requestedMicros > limit.max_request_micros) reason ??= `${limit.scope} 单次成本超过上限`;
		if (limit.max_requests != null && requests + 1 > limit.max_requests) reason ??= `${limit.scope} 请求次数超过上限`;
		if (limit.max_tokens != null && usedTokens + p.promptTokens + p.maxOutputTokens > limit.max_tokens) reason ??= `${limit.scope} token 上限不足`;
		if (limit.max_concurrency != null && concurrency + 1 > limit.max_concurrency) reason ??= `${limit.scope} 并发上限已满`;
		if (limit.allowed_models && !jsonList(limit.allowed_models)?.includes(p.model.name)) reason ??= `${limit.scope} 不允许此模型`;
		if (limit.allowed_providers && !jsonList(limit.allowed_providers)?.includes(p.model.channel_id)) reason ??= `${limit.scope} 不允许此 Provider`;
		multiplier *= limit.rate_multiplier;
		views.push({
			scope: limit.scope,
			subject_id: limit.subject_id,
			model: limit.model,
			remaining_micros: remaining,
			limit_micros: limit.limit_micros,
			max_request_micros: limit.max_request_micros,
			max_requests: limit.max_requests,
			max_tokens: limit.max_tokens,
			max_concurrency: limit.max_concurrency,
			window_seconds: limit.window_seconds,
		});
	}
	// Multiplier is calculated here to keep preview and reservation identical.
	if (!Number.isFinite(multiplier) || multiplier < 0) reason ??= "预算倍率配置无效";
	return { decision: reason ? "reject" : "allow", reason, remaining_micros: minRemaining, limits: views };
}

async function context(env: AppEnv): Promise<{ limits: BudgetLimit[]; usage: BudgetUsage[]; legacyUsage: BudgetUsage[] }> {
	const db = getDb(env);
	const [limits, budgetRows, logs] = await Promise.all([
		db.selectFrom("budget_limits").selectAll().execute(),
		db.selectFrom("budget_usage").selectAll().execute(),
		db.selectFrom("usage_logs").selectAll().where("status", "=", "success").execute(),
	]);
	const budgetIds = new Set(budgetRows.map((row) => row.request_id));
	const legacyUsage: BudgetUsage[] = logs.filter((log) => !budgetIds.has(log.id)).map((log) => ({
		request_id: `usage:${log.id}`,
		lease: "settled",
		user_id: log.user_id,
		api_key_id: log.api_key_id,
		model: log.model,
		workspace_id: null,
		session_id: null,
		cost_micros: log.cost_micros,
			tokens: log.request_tokens + log.response_tokens,
			at_ms: Date.parse(log.created_at),
			expires_ms: null,
			allowed: 1,
			funded: 1,
			valid_context: 1,
	}));
	return { limits, usage: [...budgetRows, ...legacyUsage], legacyUsage };
}

function usageWhere(scope: BudgetScope, p: BudgetRequest): { sql: string; values: Array<string | number | null> } {
	switch (scope) {
		case "organization": return { sql: "1=1", values: [] };
		case "user": return { sql: "u.user_id=?", values: [p.user.id] };
		case "api_key": return { sql: "u.api_key_id=?", values: [p.apiKeyId ?? null] };
		case "api_key_model": return { sql: "u.api_key_id=? AND u.model=?", values: [p.apiKeyId ?? null, p.model.name] };
		case "model": return { sql: "u.model=?", values: [p.model.name] };
		case "workspace": return { sql: "u.workspace_id=?", values: [p.workspaceId ?? null] };
		case "session": return { sql: "u.session_id=?", values: [p.sessionId ?? null] };
	}
}

function pgQuery(statement: [string, ...(string | number | null)[]]) {
	let index = 0;
	return CompiledQuery.raw(statement[0].replace(/\?/g, () => `$${++index}`), statement.slice(1));
}

async function availableFunds(env: AppEnv, user: User, apiKeyId?: string | null): Promise<number> {
	if (user.role === "admin") return Number.MAX_SAFE_INTEGER;
	const r = repo(env);
	const [fresh, subscriptions, key] = await Promise.all([
		r.users.findById(user.id),
		r.subscriptions.listActiveByUser(user.id),
		apiKeyId ? r.apiKeys.findQuota(apiKeyId) : Promise.resolve(null),
	]);
	const db = getDb(env);
	const nowMs = Date.now();
	const [accountHolds] = await Promise.all([
		db.selectFrom("budget_usage").select((eb) => eb.fn.coalesce(eb.fn.sum<number>("cost_micros"), eb.val(0)).as("held")).where("user_id", "=", user.id).where("expires_ms", ">", nowMs).executeTakeFirst(),
	]);
	let available = Math.max(0, (fresh?.balance_micros ?? 0) + subscriptions.reduce((sum, sub) => sum + sub.remaining_quota_micros, 0) - Number(accountHolds?.held ?? 0));
	if (apiKeyId && key?.quota_micros != null) {
		const [logs, holds] = await Promise.all([
			db.selectFrom("usage_logs").select((eb) => eb.fn.coalesce(eb.fn.sum<number>("cost_micros"), eb.val(0)).as("spent")).where("api_key_id", "=", apiKeyId).where("status", "=", "success").executeTakeFirst(),
			db.selectFrom("budget_usage").select((eb) => eb.fn.coalesce(eb.fn.sum<number>("cost_micros"), eb.val(0)).as("held")).where("api_key_id", "=", apiKeyId).where("expires_ms", ">", nowMs).executeTakeFirst(),
		]);
		available = Math.min(available, Math.max(0, key.quota_micros - Number(logs?.spent ?? 0) - Number(holds?.held ?? 0)));
	}
	return available;
}

async function validateContext(env: AppEnv, p: BudgetRequest): Promise<void> {
	if (p.apiKeyId) {
		const key = await repo(env).apiKeys.findQuota(p.apiKeyId);
		if (!key || key.user_id !== p.user.id || key.status !== "active" || (key.expires_at && key.expires_at <= new Date().toISOString())) throw forbidden("API Key 无效");
	}
	if (p.workspaceId) {
		const workspace = await repo(env).workspaces.findById(p.workspaceId);
		if (!workspace || workspace.user_id !== p.user.id) throw forbidden("工作区不属于当前用户");
	}
	if (p.sessionId) {
		const session = await repo(env).conversations.findById(p.sessionId);
		if (!session || session.user_id !== p.user.id) throw forbidden("会话不属于当前用户");
		if (p.workspaceId && session.workspace_id !== p.workspaceId) throw forbidden("会话不属于该工作区");
	}
	if (p.user.group_id) {
		const group = await repo(env).groups.findById(p.user.group_id);
		const allowed = jsonList(group?.available_models ?? null);
		if (allowed && !allowed.includes(p.model.name)) throw forbidden("当前用户组不允许使用该模型");
	}
	if (!p.model.enabled) throw forbidden("模型已停用");
	let capabilities: Record<string, boolean> = { chat: true };
	try { capabilities = JSON.parse(p.model.capabilities) as Record<string, boolean>; } catch { /* legacy model defaults to chat */ }
	const capability = p.capability ?? "chat";
	if (!capabilities[capability]) throw new ApiError(400, "capability_mismatch", `模型 ${p.model.name} 不支持 ${capability}`);
}

function normalizedMaxOutput(value: number | undefined): number {
	if (value == null) return 4096;
	if (!Number.isSafeInteger(value) || value < 1 || value > MAX_OUTPUT_TOKENS) throw badRequest(`max_output_tokens 必须为 1-${MAX_OUTPUT_TOKENS}`);
	return value;
}

function allowedChannelIds(limits: BudgetLimit[]): string[] | undefined {
	const providerLists = limits
		.map((limit) => jsonList(limit.allowed_providers))
		.filter((list): list is string[] => list !== null);
	if (!providerLists.length) return undefined;
	return [...new Set(providerLists.reduce((allowed, list) => allowed.filter((id) => list.includes(id))))];
}

export async function reserveFixedBudget(env: AppEnv, p: BudgetRequest, perRequest = true): Promise<BudgetReservation> {
	await validateContext(env, p);
	const { limits } = await context(env);
	const applicable = matchingLimits(limits, p);
	const multiplier = (p.baseMultiplier ?? 1) * applicable.reduce((m, l) => m * l.rate_multiplier, 1);
	const amount = computeCostMicros(p.model, multiplier, { promptTokens: p.promptTokens, completionTokens: 0 }, perRequest);
	await reserveBudget(env, p, amount);
	return { ...p, rateMultiplier: multiplier, allowedChannelIds: allowedChannelIds(applicable) };
}

export async function previewCost(
	env: AppEnv,
	params: Omit<BudgetRequest, "requestId" | "promptTokens" | "maxOutputTokens"> & { message: string; maxOutputTokens?: number },
): Promise<BudgetDecision & { model: string; provider: string; input_tokens: number; output_tokens: number; min_micros: number; max_micros: number; rate_multiplier: number }> {
	const maxOutputTokens = normalizedMaxOutput(params.maxOutputTokens);
	const promptTokens = estimateTokens(params.message);
	const p: BudgetRequest = { ...params, requestId: crypto.randomUUID(), promptTokens, maxOutputTokens };
	await validateContext(env, p);
	const { limits, usage } = await context(env);
	const applicable = matchingLimits(limits, p);
	const multiplier = (p.baseMultiplier ?? 1) * applicable.reduce((m, l) => m * l.rate_multiplier, 1);
	const minMicros = computeCostMicros(p.model, multiplier, { promptTokens, completionTokens: 0 });
	const maxMicros = computeCostMicros(p.model, multiplier, { promptTokens, completionTokens: maxOutputTokens });
	const d = decisionFor(applicable, usage, p, maxMicros);
	const funds = p.user.role === "admin" ? null : await availableFunds(env, p.user);
	if (funds != null && maxMicros > funds) return { ...d, decision: "reject", reason: d.reason ?? "余额与订阅额度不足", remaining_micros: d.remaining_micros == null ? funds : Math.min(d.remaining_micros, funds), model: p.model.name, provider: p.model.channel_id, input_tokens: promptTokens, output_tokens: maxOutputTokens, min_micros: minMicros, max_micros: maxMicros, rate_multiplier: multiplier };
	return { ...d, remaining_micros: funds == null ? d.remaining_micros : d.remaining_micros == null ? funds : Math.min(d.remaining_micros, funds), model: p.model.name, provider: p.model.channel_id, input_tokens: promptTokens, output_tokens: maxOutputTokens, min_micros: minMicros, max_micros: maxMicros, rate_multiplier: multiplier };
}

export async function reserveChatBudget(env: AppEnv, p: Omit<BudgetRequest, "promptTokens" | "maxOutputTokens"> & { message: string; maxOutputTokens?: number; rounds?: number }): Promise<BudgetReservation> {
	const maxOutputTokens = normalizedMaxOutput(p.maxOutputTokens);
	const promptTokens = estimateTokens(p.message);
	const rounds = p.rounds ?? 1;
	if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 3) throw badRequest("工具轮次无效");
	const request: BudgetRequest = { ...p, promptTokens: promptTokens * rounds, maxOutputTokens: maxOutputTokens * rounds };
	await validateContext(env, request);
	const { limits } = await context(env);
	const applicable = matchingLimits(limits, request);
	const multiplier = (p.baseMultiplier ?? 1) * applicable.reduce((m, l) => m * l.rate_multiplier, 1);
	const cost = computeCostMicros(p.model, multiplier, { promptTokens: request.promptTokens, completionTokens: request.maxOutputTokens });
	await reserveBudget(env, request, cost);
	return { ...request, rateMultiplier: multiplier, allowedChannelIds: allowedChannelIds(applicable) };
}

/** Reserve the worst-case request cost before any upstream call. */
export async function reserveBudget(env: AppEnv, p: BudgetRequest, reserveMicros: number): Promise<BudgetDecision> {
	if (!Number.isSafeInteger(reserveMicros) || reserveMicros < 0) throw badRequest("预算金额无效");
	await validateContext(env, p);
	const nowMs = Date.now();
	if (p.user.role !== "admin" && reserveMicros > await availableFunds(env, p.user, p.apiKeyId)) throw insufficientBalance();
	const { limits, usage, legacyUsage } = await context(env);
	const applicable = matchingLimits(limits, p);
	const d = decisionFor(applicable, usage, p, reserveMicros, nowMs);
	if (d.decision === "reject") throw new ApiError(402, "budget_exceeded", d.reason ?? "预算不足", d);
	const lease = crypto.randomUUID();
	const checks: string[] = [];
	const checkValues: Array<string | number | null> = [];
	for (const limit of applicable) {
		const scope = usageWhere(limit.scope, p);
		const legacy = usageMatches({ scope: limit.scope }, p, legacyUsage, nowMs, limit.window_seconds);
		const legacyCost = legacy.reduce((sum, row) => sum + row.cost_micros, 0);
		const legacyCount = legacy.length;
		const legacyTokens = legacy.reduce((sum, row) => sum + row.tokens, 0);
		const active = `${scope.sql} AND (u.expires_ms IS NULL OR u.expires_ms > ?)`;
		const activeValues = [...scope.values, nowMs];
		const window = limit.window_seconds ? ` AND u.at_ms >= ?` : "";
		const windowValues = limit.window_seconds ? [nowMs - limit.window_seconds * 1000] : [];
		const where = `${active}${window}`;
		const values = [...activeValues, ...windowValues];
		if (limit.limit_micros != null) {
			checks.push(`COALESCE((SELECT SUM(u.cost_micros) FROM budget_usage u WHERE ${where}),0)+?+?<=?`);
			checkValues.push(...values, legacyCost, reserveMicros, limit.limit_micros);
		}
		if (limit.max_request_micros != null) {
			checks.push("?<=?"); checkValues.push(reserveMicros, limit.max_request_micros);
		}
		if (limit.max_requests != null) {
			checks.push(`(SELECT COUNT(*) FROM budget_usage u WHERE ${where})+?+1<=?`);
			checkValues.push(...values, legacyCount, limit.max_requests);
		}
		if (limit.max_tokens != null) {
			checks.push(`COALESCE((SELECT SUM(u.tokens) FROM budget_usage u WHERE ${where}),0)+?+?<=?`);
			checkValues.push(...values, legacyTokens, p.promptTokens + p.maxOutputTokens, limit.max_tokens);
		}
		if (limit.max_concurrency != null) {
			checks.push(`(SELECT COUNT(*) FROM budget_usage u WHERE ${scope.sql} AND u.expires_ms IS NOT NULL AND u.expires_ms>?) + 1 <= ?`);
			checkValues.push(...scope.values, nowMs, limit.max_concurrency);
		}
	}
	const guard = checks.length ? checks.join(" AND ") : "1=1";
	const key = p.apiKeyId ? await repo(env).apiKeys.findQuota(p.apiKeyId) : null;
	const keyGuard = p.apiKeyId && key?.quota_micros != null ? "COALESCE((SELECT SUM(cost_micros) FROM usage_logs WHERE api_key_id=? AND status='success'),0)+COALESCE((SELECT SUM(cost_micros) FROM budget_usage WHERE api_key_id=? AND expires_ms>?),0)+?<=?" : "1=1";
	const keyArgs: Array<string | number | null> = p.apiKeyId && key?.quota_micros != null ? [p.apiKeyId, p.apiKeyId, nowMs, reserveMicros, key.quota_micros] : [];
	const statement = `INSERT INTO budget_usage (request_id,lease,user_id,api_key_id,model,workspace_id,session_id,cost_micros,tokens,at_ms,expires_ms,allowed,funded,valid_context) VALUES (?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ${guard} THEN 1 ELSE 0 END,CASE WHEN (EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin') OR COALESCE((SELECT balance_micros FROM users WHERE id=?),0)+COALESCE((SELECT SUM(remaining_quota_micros) FROM subscriptions WHERE user_id=? AND expires_at>?),0)>=COALESCE((SELECT SUM(cost_micros) FROM budget_usage WHERE user_id=? AND expires_ms>?),0)+?) AND (${keyGuard}) THEN 1 ELSE 0 END,1)`;
	const args: Array<string | number | null> = [p.requestId, lease, p.user.id, p.apiKeyId ?? null, p.model.name, p.workspaceId ?? null, p.sessionId ?? null, reserveMicros, p.promptTokens + p.maxOutputTokens, nowMs, nowMs + HOLD_MS, ...checkValues, p.user.id, p.user.id, p.user.id, new Date(nowMs).toISOString(), p.user.id, nowMs, reserveMicros, ...keyArgs];
	try {
		if ((env.STORAGE_DRIVER ?? "d1").toLowerCase() === "postgres") {
			const db = getDb(env);
			await db.transaction().execute(async (tx) => {
				const ids = applicable.map((limit) => limit.id).sort();
				if (ids.length) {
					const lock = pgQuery([`SELECT id FROM budget_limits WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, ...ids]);
					await tx.executeQuery(lock);
				}
				await tx.executeQuery(CompiledQuery.raw("SELECT id FROM users WHERE id=$1 FOR UPDATE", [p.user.id]));
				await tx.executeQuery(CompiledQuery.raw("SELECT id FROM subscriptions WHERE user_id=$1 ORDER BY id FOR UPDATE", [p.user.id]));
				await tx.executeQuery(pgQuery([statement, ...args]));
			});
		} else {
			await env.DB.batch([env.DB.prepare(statement).bind(...args)]);
		}
	} catch (err) {
		if (/budget_allowed/i.test(`${err} ${err instanceof Error ? err.cause : ""}`)) throw new ApiError(402, "budget_exceeded", "并发预算已用尽");
		if (/budget_funds/i.test(`${err} ${err instanceof Error ? err.cause : ""}`)) throw insufficientBalance();
		if (/duplicate|unique|budget_usage_pkey|budget_usage\.request_id/i.test(String(err))) throw new ApiError(409, "request_already_reserved", "请求已预留或结算");
		throw err;
	}
	return d;
}

export async function assertBudgetHold(env: AppEnv, requestId: string, p?: BudgetRequest): Promise<void> {
	const hold = await getDb(env).selectFrom("budget_usage").selectAll().where("request_id", "=", requestId).executeTakeFirst();
	if (!hold || hold.expires_ms == null || hold.expires_ms <= Date.now()) throw new ApiError(402, "budget_reservation_expired", "预算预留已过期");
	if (p) {
		const { limits, usage } = await context(env);
		const currentLimits = matchingLimits(limits, p).map((limit) => ({ ...limit, max_request_micros: null, max_requests: null, max_tokens: null, max_concurrency: null }));
		const currentRequest = { ...p, promptTokens: 0, maxOutputTokens: 0 };
		const current = decisionFor(currentLimits, usage, currentRequest, 0);
		if (current.decision === "reject") throw new ApiError(402, "budget_exceeded", current.reason ?? "当前预算策略不允许继续请求", current);
	}
}

export async function releaseBudget(env: AppEnv, requestId: string): Promise<void> {
	await getDb(env).deleteFrom("budget_usage").where("request_id", "=", requestId).where("expires_ms", "is not", null).execute();
}

export { normalizedMaxOutput, MAX_OUTPUT_TOKENS };
export const evaluateBudgetDecision = decisionFor;
