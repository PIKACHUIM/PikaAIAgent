/**
 * 例行任务执行（Cron）：按简单间隔策略运行启用中的自动化，结果写入笔记
 */

import type { AppEnv } from "../env";
import { repo } from "../middleware/auth";
import { complete } from "./agents";
import { chargeUsage, computeCostMicros, getRateMultiplier } from "./billing";

const MIN_INTERVAL_MS = 6 * 3600 * 1000;

function isDue(lastRunAt: string | null, now: number): boolean {
	if (!lastRunAt) return true;
	const last = new Date(lastRunAt).getTime();
	if (Number.isNaN(last)) return true;
	return now - last >= MIN_INTERVAL_MS;
}

export async function runRoutines(env: AppEnv): Promise<number> {
	const r = repo(env);
	const automations = await r.automations.listAll();
	if (automations.length === 0) return 0;

	const models = await r.models.listAll(true);
	const defaultModel = models.find((m) => {
		try {
			return (JSON.parse(m.capabilities) as { chat?: boolean }).chat === true;
		} catch {
			return true;
		}
	});
	if (!defaultModel) return 0;

	let executed = 0;
	const now = Date.now();
	for (const automation of automations.slice(0, 5)) {
		if (!isDue(automation.last_run_at, now)) continue;
		const user = await r.users.findById(automation.user_id);
		if (!user || user.status !== "active") continue;
		try {
			const out = await complete(
				env,
				defaultModel.name,
				[
					{
						role: "system",
						content: "你在执行一条例行任务。请直接给出结果，不要寒暄。",
					},
					{ role: "user", content: automation.prompt },
				],
			);
			await r.notes.create({
				user_id: user.id,
				title: `[例行] ${automation.name}`,
				content: out.text,
			});
			const multiplier = await getRateMultiplier(env, user);
			const cost = computeCostMicros(defaultModel, multiplier, {
				promptTokens: out.promptTokens,
				completionTokens: out.completionTokens,
			});
			await chargeUsage(env, user, {
				model: defaultModel,
				channelId: defaultModel.channel_id,
				promptTokens: out.promptTokens,
				completionTokens: out.completionTokens,
				costMicros: cost,
			}).catch(() => undefined);
			await r.automations.update(automation.id, {
				last_run_at: new Date().toISOString(),
			});
			executed++;
		} catch (err) {
			console.error("[Routine] 执行失败", automation.id, err);
		}
	}
	return executed;
}
