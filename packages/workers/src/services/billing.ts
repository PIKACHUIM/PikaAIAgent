/**
 * 计费服务：倍率、预检、扣费、账本与用量日志
 */

import type { AppEnv } from "../env";
import type { Model, User } from "../db/types";
import { repo } from "../middleware/auth";
import { insufficientBalance } from "../lib/api-error";

import {
	computeCostMicros,
	estimateTokens,
	type UsageInput,
} from "./pricing";

export { computeCostMicros, estimateTokens };
export type { UsageInput };

/** 用户倍率：用户分组倍率，默认 1.0；管理员 1.0 */
export async function getRateMultiplier(
	env: AppEnv,
	user: User,
): Promise<number> {
	if (user.role === "admin") return 1;
	if (!user.group_id) return 1;
	const group = await repo(env).groups.findById(user.group_id);
	return group?.rate_multiplier ?? 1;
}

/** 预检：余额与订阅额度都为空时拒绝 */
export async function assertCanSpend(env: AppEnv, user: User): Promise<void> {
	if (user.role === "admin") return;
	if (user.balance_micros > 0) return;
	const subs = await repo(env).subscriptions.listActiveByUser(user.id);
	const hasQuota = subs.some((s) => s.remaining_quota_micros > 0);
	if (!hasQuota) throw insufficientBalance();
}

/** 扣费：先扣订阅额度，再扣余额；写入用量日志与账本 */
export async function chargeUsage(
	env: AppEnv,
	user: User,
	params: {
		model: Model;
		channelId: string;
		promptTokens: number;
		completionTokens: number;
		costMicros: number;
		apiKeyId?: string | null;
		requestDurationMs?: number | null;
	},
): Promise<void> {
	const r = repo(env);
	const { model, costMicros } = params;

	await r.usageLogs.create({
		user_id: user.id,
		api_key_id: params.apiKeyId ?? null,
		model: model.name,
		channel_id: params.channelId,
		request_tokens: params.promptTokens,
		response_tokens: params.completionTokens,
		cost_micros: costMicros,
		status: "success",
		request_duration_ms: params.requestDurationMs ?? null,
	});

	if (user.role === "admin" || costMicros <= 0) return;

	let remaining = costMicros;
	const subs = await r.subscriptions.listActiveByUser(user.id);
	for (const sub of subs) {
		if (remaining <= 0) break;
		if (sub.remaining_quota_micros <= 0) continue;
		const used = Math.min(sub.remaining_quota_micros, remaining);
		await r.subscriptions.consumeQuota(sub.id, used);
		remaining -= used;
	}
	if (remaining <= 0) return;

	const fresh = (await r.users.findById(user.id)) ?? user;
	const before = fresh.balance_micros;
	const after = before - remaining;
	await r.users.adjustBalance(fresh.id, -remaining);
	await r.ledger.create({
		user_id: fresh.id,
		entry_type: "usage",
		amount_micros: -remaining,
		balance_before_micros: before,
		balance_after_micros: after,
		notes: `模型 ${model.name} 调用消耗`,
	});
}
