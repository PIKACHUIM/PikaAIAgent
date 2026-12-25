/** 例行任务：UTC cron、原子时间槽认领、预算预留和失败留痕。 */
import { getDb } from "../db";
import type { Automation } from "../db/types";
import type { AppEnv } from "../env";
import { repo } from "../middleware/auth";
import { chargeUsage, computeCostMicros, getRateMultiplier } from "./billing";
import { releaseBudget, reserveChatBudget } from "./budget";
import { complete } from "./agents";

const MAX_AUTOMATIONS_PER_TICK = 20;
const MAX_OUTPUT_TOKENS = 4096;

function field(value: number, expr: string, min: number, max: number): boolean {
	if (expr === "*") return true;
	return expr.split(",").some((part) => {
		const [raw, stepRaw] = part.split("/");
		const step = stepRaw ? Number(stepRaw) : 1;
		if (!Number.isSafeInteger(step) || step < 1) return false;
		if (raw === "*") return value % step === 0;
		const range = raw.split("-").map(Number);
		if (range.some((n) => !Number.isSafeInteger(n))) return false;
		const start = range[0]!; const end = range[1] ?? start;
		return value >= start && value <= end && (value - start) % step === 0 && start >= min && end <= max;
	});
}

function dueSlot(schedule: string, now: Date): Date | null {
	const parts = schedule.trim().split(/\s+/);
	if (parts.length !== 5) return null;
	const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
	// A six-hour Worker wake-up must catch the latest matching minute, not only
	// an exact current minute. Look back at most six hours.
	for (let offset = 0; offset <= 6 * 60; offset++) {
		const candidate = new Date(now.getTime() - offset * 60_000);
		const values = [candidate.getUTCMinutes(), candidate.getUTCHours(), candidate.getUTCDate(), candidate.getUTCMonth() + 1, candidate.getUTCDay()];
		if (parts.every((expr, i) => field(values[i]!, expr, bounds[i]![0], bounds[i]![1]))) {
			return new Date(Date.UTC(candidate.getUTCFullYear(), candidate.getUTCMonth(), candidate.getUTCDate(), candidate.getUTCHours(), candidate.getUTCMinutes()));
		}
	}
	return null;
}

function automationSlot(automation: Automation, now = new Date()): Date | null {
	const current = dueSlot(automation.schedule_cron, now);
	if (!current) return null;
	const previous = automation.last_run_at ? Date.parse(automation.last_run_at) : 0;
	const activated = Date.parse(automation.updated_at || automation.created_at);
	return current.getTime() > previous && current.getTime() >= activated ? current : null;
}

async function claim(db: ReturnType<typeof getDb>, automation: Automation, slot: Date): Promise<boolean> {
	const result = await db.updateTable("automations")
		.set({ last_run_at: slot.toISOString() })
		.where("id", "=", automation.id)
		.where("enabled", "=", 1)
		.where("updated_at", "=", automation.updated_at)
		.where((eb) => eb.or([
			eb("last_run_at", "is", null), eb("last_run_at", "<", slot.toISOString()),
		]))
		.returning("id").executeTakeFirst();
	return Boolean(result);
}

export async function runRoutines(env: AppEnv): Promise<number> {
	const db = getDb(env);
	const r = repo(env);
	const automations = await r.automations.listAll();
	const models = await r.models.listAll(true);
	const model = models.find((item) => {
		try { return (JSON.parse(item.capabilities) as { chat?: boolean }).chat !== false; } catch { return true; }
	});
	if (!model) return 0;
	let executed = 0;
	const now = new Date();
	let claimed = 0;
	// Prioritize never-run and least recently serviced tasks; not-due rows do not consume slots.
	automations.sort((a,b) => (a.last_run_at ?? "").localeCompare(b.last_run_at ?? ""));
	for (const automation of automations) {
		if (claimed >= MAX_AUTOMATIONS_PER_TICK) break;
		const slot = automationSlot(automation, now);
		if (!slot || !(await claim(db, automation, slot))) continue;
		claimed++;
		const user = await r.users.findById(automation.user_id);
		if (!user || user.status !== "active") continue;
		const requestId = `automation:${automation.id}:${slot.toISOString()}`;
		let reserved = false;
		try {
			const messages = [
				{ role: "system", content: "你在执行一条例行任务。请直接给出结果，不要寒暄。" },
				{ role: "user", content: automation.prompt },
			];
			const budget = await reserveChatBudget(env, {
				requestId, user, model, message: JSON.stringify(messages), maxOutputTokens: MAX_OUTPUT_TOKENS,
				baseMultiplier: await getRateMultiplier(env, user),
			});
			reserved = true;
			const out = await complete(env, model.name, messages, { allowedChannelIds: budget.allowedChannelIds, maxOutputTokens: budget.maxOutputTokens });
			const cost = computeCostMicros(model, budget.rateMultiplier, out);
			await chargeUsage(env, user, {
				requestId, budgetRequestId: requestId, model, channelId: out.channelId,
				promptTokens: out.promptTokens, completionTokens: out.completionTokens, costMicros: cost,
			});
			await r.notes.create({ user_id: user.id, title: `[例行] ${automation.name}`, content: out.text });
			executed++;
		} catch (error) {
			if (reserved) await releaseBudget(env, requestId).catch(() => undefined);
			console.error("[Routine] 执行失败", automation.id, error);
		}
	}
	return executed;
}

export { dueSlot };
