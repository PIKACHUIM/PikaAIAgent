import { CompiledQuery } from "kysely";
import { getDb } from "../db";
import type { AppEnv } from "../env";
import { ApiError, conflict, insufficientBalance } from "../lib/api-error";

export interface Charge {
	id: string;
	userId: string;
	model: string;
	channelId: string;
	promptTokens: number;
	completionTokens: number;
	costMicros: number;
	apiKeyId: string | null;
	duration: number | null;
	budgetRequestId?: string | null;
}

type Statement = [string, ...(string | number | null)[]];
function pgQuery([query, ...args]: Statement) {
	let i = 0;
	return CompiledQuery.raw(
		query.replace(/\?/g, () => `$${++i}`),
		args,
	);
}

// The entire D1 batch is one transaction. PostgreSQL additionally serializes
// settlements for this account with a row lock before reading its subscriptions.
export async function settle(env: AppEnv, p: Charge) {
	for (const value of [p.costMicros, p.promptTokens, p.completionTokens]) {
		if (!Number.isSafeInteger(value) || value < 0)
			throw new RangeError("Invalid usage amount");
	}
	const now = new Date().toISOString();
	const budgetRequestTokens = p.promptTokens + p.completionTokens;
	const budgetLinkCheck = p.budgetRequestId
		? "EXISTS(SELECT 1 FROM budget_usage b WHERE b.request_id=? AND b.user_id=account.id AND b.expires_ms IS NULL AND b.cost_micros=? AND b.tokens=?)"
		: "1=1";
	const statements: Statement[] = [
		...(p.budgetRequestId ? [[
			`UPDATE budget_usage SET cost_micros=?,tokens=?,expires_ms=NULL,allowed=CASE WHEN expires_ms>? AND ?<=cost_micros AND ?<=tokens THEN 1 ELSE 0 END WHERE request_id=?`,
			p.costMicros,
			budgetRequestTokens,
			Date.now(),
			p.costMicros,
			budgetRequestTokens,
			p.budgetRequestId,
		] as Statement] : []),
		[
			`INSERT INTO usage_logs (id,user_id,api_key_id,model,channel_id,request_tokens,response_tokens,cost_micros,status,request_duration_ms,created_at) VALUES (?,?,?,?,?,?,?,?,'success',?,?)`,
			p.id,
			p.userId,
			p.apiKeyId,
			p.model,
			p.channelId,
			p.promptTokens,
			p.completionTokens,
			p.costMicros,
			p.duration,
			now,
		],
		[
			`INSERT INTO billing_allocations (receipt_id,subscription_id,amount)
		 SELECT ?,id,CASE WHEN quota < remaining THEN quota ELSE remaining END FROM (
		   SELECT id,remaining_quota_micros AS quota,CAST(? AS BIGINT) - COALESCE(SUM(remaining_quota_micros) OVER (ORDER BY expires_at DESC,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS remaining
		   FROM subscriptions WHERE user_id=? AND expires_at>? AND remaining_quota_micros>0
		 ) eligible WHERE remaining>0 AND EXISTS (SELECT 1 FROM users WHERE id=? AND role<>'admin')`,
			p.id,
			p.costMicros,
			p.userId,
			now,
			p.userId,
		],
		[
			`INSERT INTO billing_receipts (id,user_id,balance_part,balance_after,budget_funded)
		 SELECT ?,id,part,balance_after,CASE WHEN role='admin' OR (balance_after+COALESCE((SELECT SUM(remaining_quota_micros) FROM subscriptions WHERE user_id=account.id AND expires_at>? AND remaining_quota_micros>0),0)-COALESCE((SELECT SUM(amount) FROM billing_allocations WHERE receipt_id=?),0)>=COALESCE((SELECT SUM(cost_micros) FROM budget_usage WHERE user_id=account.id AND expires_ms>?),0) AND ${budgetLinkCheck}) THEN 1 ELSE 0 END FROM (
		   SELECT id,role,balance_micros,CASE WHEN role='admin' THEN 0 ELSE CAST(? AS BIGINT)-COALESCE((SELECT SUM(amount) FROM billing_allocations WHERE receipt_id=?),0) END AS part,CASE WHEN role='admin' THEN 0 ELSE balance_micros-(CAST(? AS BIGINT)-COALESCE((SELECT SUM(amount) FROM billing_allocations WHERE receipt_id=?),0)) END AS balance_after FROM users WHERE id=?
		 ) account`,
			p.id,
			now,
			p.id,
			Date.now(),
			...(p.budgetRequestId ? [p.budgetRequestId, p.costMicros, budgetRequestTokens] as Statement : []),
			p.costMicros,
			p.id,
			p.costMicros,
			p.id,
			p.userId,
		],
		[
			`UPDATE subscriptions SET remaining_quota_micros=remaining_quota_micros-(SELECT amount FROM billing_allocations WHERE receipt_id=? AND subscription_id=subscriptions.id),updated_at=? WHERE id IN (SELECT subscription_id FROM billing_allocations WHERE receipt_id=?)`,
			p.id,
			now,
			p.id,
		],
		[
			`UPDATE users SET balance_micros=(SELECT balance_after FROM billing_receipts WHERE id=?),updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM billing_receipts WHERE id=? AND balance_part>0)`,
			p.id,
			now,
			p.userId,
			p.id,
		],
		[
			`INSERT INTO ledger_entries (id,user_id,entry_type,amount_micros,balance_before_micros,balance_after_micros,reference_id,notes,created_at) SELECT id,user_id,'usage',-balance_part,balance_after+balance_part,balance_after,id,?,? FROM billing_receipts WHERE id=? AND balance_part>0`,
			`模型 ${p.model} 调用消耗`,
			now,
			p.id,
		],
	];
	try {
		if (env.STORAGE_DRIVER?.toLowerCase() === "postgres") {
			await getDb(env)
				.transaction()
				.execute(async (tx) => {
					const account = await tx.executeQuery(
						pgQuery(["SELECT id FROM users WHERE id=? FOR UPDATE", p.userId]),
					);
					if (!account.rows.length) throw new Error("Billing account missing");
					await tx.executeQuery(
						pgQuery([
							"SELECT id FROM subscriptions WHERE user_id=? ORDER BY id FOR UPDATE",
							p.userId,
						]),
					);
					for (const stmt of statements) await tx.executeQuery(pgQuery(stmt));
				});
		} else {
			await env.DB.batch(
				statements.map(([query, ...args]) =>
					env.DB.prepare(query).bind(...args),
				),
			);
		}
	} catch (err) {
		const message = `${err} ${err instanceof Error ? err.cause : ""}`;
		if (/budget_allowed/i.test(message)) throw new ApiError(402, "budget_exceeded", "实际用量超过预留或预算预留已过期");
		if (/budget_funded/i.test(message)) throw new ApiError(402, "insufficient_balance", "可用余额已被其他请求占用");
		if (/billing_sufficient_funds/i.test(message)) throw insufficientBalance();
		if (
			/usage_logs_pkey|UNIQUE constraint failed: usage_logs\.id/i.test(message)
		)
			throw conflict("请求已结算");
		throw err;
	}
}
