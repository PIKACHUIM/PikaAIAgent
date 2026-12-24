/**
 * 计费服务：倍率、预检、扣费、账本与用量日志
 */

import type { AppEnv } from "../env";
import type { Model, User } from "../db/types";
import { repo } from "../middleware/auth";
import { insufficientBalance } from "../lib/api-error";
import { settle } from "./settlement";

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
		requestId?: string;
		model: Model;
		channelId: string;
		promptTokens: number;
		completionTokens: number;
		costMicros: number;
		apiKeyId?: string | null;
		requestDurationMs?: number | null;
		budgetRequestId?: string | null;
	},
): Promise<void> {
	await settle(env, {
		id: params.requestId ?? crypto.randomUUID(),
		userId: user.id,
		model: params.model.name,
		channelId: params.channelId,
		promptTokens: params.promptTokens,
		completionTokens: params.completionTokens,
		costMicros: params.costMicros,
		apiKeyId: params.apiKeyId ?? null,
		duration: params.requestDurationMs ?? null,
		budgetRequestId: params.budgetRequestId ?? null,
	});
}
