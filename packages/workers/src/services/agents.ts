/**
 * 多角色 Agent：目标拆解、并行执行、失败隔离、汇总与计费
 */

import type { AgentRun, AgentTeam, User } from "../db/types";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/api-error";
import { repo } from "../middleware/auth";
import {
	chargeUsage,
	computeCostMicros,
	estimateTokens,
	getRateMultiplier,
} from "./billing";
import { callUpstreamWithFailover, toUpstreamError } from "./upstream";

export const MAX_TEAM_ROLES = 6;
export const MAX_RUN_TASKS = 4;
export const MAX_ROLE_NAME = 80;
export const MAX_ROLE_PROMPT = 4000;
export const MAX_TASK_TEXT = 4000;
export const AGENT_BATCH_SIZE = 3;
const AGENT_CALL_TIMEOUT_MS = 120_000;

export interface TeamRole {
	name: string;
	prompt?: string;
}

export interface PlannedTask {
	role: string;
	task: string;
}

export type AgentStepStatus =
	| "pending"
	| "running"
	| "succeeded"
	| "failed"
	| "canceled";

export interface PlanStep extends PlannedTask {
	id: string;
	status: AgentStepStatus;
	output: string;
	error?: string;
}

export interface UsageTotals {
	promptTokens: number;
	completionTokens: number;
}

export interface PlanWithUsage {
	tasks: PlannedTask[];
	usage: UsageTotals;
	fallback: boolean;
}

export interface TeamRunParams {
	team: AgentTeam;
	goal: string;
	model: string;
	plan?: PlannedTask[];
}

interface Completion {
	text: string;
	promptTokens: number;
	completionTokens: number;
}

const DEFAULT_ROLE = "通用助手";

function emptyUsage(): UsageTotals {
	return { promptTokens: 0, completionTokens: 0 };
}

function addUsage(total: UsageTotals, next: UsageTotals): void {
	total.promptTokens += Math.max(0, next.promptTokens);
	total.completionTokens += Math.max(0, next.completionTokens);
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export async function complete(
	env: AppEnv,
	modelName: string,
	messages: Array<{ role: string; content: string }>,
	options?: { signal?: AbortSignal },
): Promise<Completion> {
	const { res } = await callUpstreamWithFailover(env, modelName, {
		path: "/chat/completions",
		body: { model: modelName, messages, temperature: 0.4 },
		signal: options?.signal ?? AbortSignal.timeout(AGENT_CALL_TIMEOUT_MS),
	});
	if (!res.ok) throw await toUpstreamError(res, "Agent");
	const data = (await res.json()) as {
		usage?: { prompt_tokens?: number; completion_tokens?: number };
		choices?: Array<{ message?: { content?: string } }>;
	};
	const text = data.choices?.[0]?.message?.content ?? "";
	return {
		text,
		promptTokens:
			data.usage?.prompt_tokens ??
			estimateTokens(messages.map((m) => m.content).join("\n")),
		completionTokens: data.usage?.completion_tokens ?? estimateTokens(text),
	};
}

/** 容错解析团队角色：过滤空项、去重、截断到 6 个 */
export function parseRoles(team: Pick<AgentTeam, "roles">): TeamRole[] {
	let raw: unknown;
	try {
		raw = JSON.parse(team.roles);
	} catch {
		raw = [];
	}
	const roles: TeamRole[] = [];
	const seen = new Set<string>();
	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (!item || typeof item !== "object") continue;
			const candidate = item as { name?: unknown; prompt?: unknown };
			const name =
				typeof candidate.name === "string"
					? candidate.name.trim().slice(0, MAX_ROLE_NAME)
					: "";
			if (!name || seen.has(name)) continue;
			seen.add(name);
			const prompt =
				typeof candidate.prompt === "string"
					? candidate.prompt.trim().slice(0, MAX_ROLE_PROMPT)
					: "";
			roles.push(prompt ? { name, prompt } : { name });
			if (roles.length >= MAX_TEAM_ROLES) break;
		}
	}
	return roles.length > 0 ? roles : [{ name: DEFAULT_ROLE }];
}

/** 统一计划格式：角色名尽量对齐到团队角色，任务文本限长 */
export function normalizePlan(raw: unknown, roles?: TeamRole[]): PlannedTask[] {
	if (!Array.isArray(raw)) return [];
	const result: PlannedTask[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const candidate = item as { role?: unknown; task?: unknown };
		const rawRole =
			typeof candidate.role === "string"
				? candidate.role.trim().slice(0, MAX_ROLE_NAME)
				: "";
		const task =
			typeof candidate.task === "string"
				? candidate.task.trim().slice(0, MAX_TASK_TEXT)
				: "";
		if (!rawRole || !task) continue;
		const matched = roles
			? (roles.find((role) => role.name === rawRole) ??
				roles.find((role) => role.name.toLowerCase() === rawRole.toLowerCase()))
			: undefined;
		result.push({ role: matched?.name ?? rawRole, task });
		if (result.length >= MAX_RUN_TASKS) break;
	}
	return result;
}

function extractPlanObject(text: string): unknown {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = fenced?.[1] ?? text;
	const start = candidate.indexOf("{");
	const end = candidate.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	try {
		return JSON.parse(candidate.slice(start, end + 1));
	} catch {
		return null;
	}
}

/** 拆解目标并返回本次规划消耗；模型返回非法 JSON 或失败时按角色兜底 */
export async function planTasksWithUsage(
	env: AppEnv,
	model: string,
	team: Pick<AgentTeam, "roles">,
	goal: string,
): Promise<PlanWithUsage> {
	const roles = parseRoles(team);
	const usage = emptyUsage();
	const prompt = `你是任务规划器。团队角色：${roles.map((r) => r.name).join("、")}。
请把用户目标拆成 2-4 个子任务，每个子任务指定一个角色。
只输出 JSON：{"subtasks":[{"role":"角色名","task":"具体要做什么"}]}
用户目标：${goal}`;
	try {
		const out = await complete(env, model, [{ role: "user", content: prompt }]);
		addUsage(usage, out);
		const parsed = extractPlanObject(out.text);
		const rawSubtasks =
			parsed && typeof parsed === "object"
				? (parsed as { subtasks?: unknown }).subtasks
				: undefined;
		const tasks = normalizePlan(rawSubtasks, roles);
		if (tasks.length > 0) return { tasks, usage, fallback: false };
	} catch (err) {
		console.error("[Agent] 规划失败，使用兜底方案", err);
	}
	return {
		tasks: roles.slice(0, 2).map((role) => ({ role: role.name, task: goal })),
		usage,
		fallback: true,
	};
}

/** 拆解目标为子任务；模型返回非法 JSON 时按角色兜底 */
export async function planTasks(
	env: AppEnv,
	model: string,
	team: Pick<AgentTeam, "roles">,
	goal: string,
): Promise<PlannedTask[]> {
	return (await planTasksWithUsage(env, model, team, goal)).tasks;
}

/** 记录 Agent 调用消耗并返回本次费用；计费失败仅记录日志，不丢失结果 */
export async function billAgentUsage(
	env: AppEnv,
	user: User,
	modelName: string,
	usage: UsageTotals,
): Promise<number> {
	if (usage.promptTokens <= 0 && usage.completionTokens <= 0) return 0;
	try {
		const r = repo(env);
		const model = await r.models.findByName(modelName);
		if (!model) return 0;
		const multiplier = await getRateMultiplier(env, user);
		const cost = computeCostMicros(model, multiplier, usage);
		if (cost > 0) {
			await chargeUsage(env, user, {
				model,
				channelId: model.channel_id,
				promptTokens: usage.promptTokens,
				completionTokens: usage.completionTokens,
				costMicros: cost,
			}).catch((err) => console.error("[Agent] 计费失败", err));
		}
		return cost;
	} catch (err) {
		console.error("[Agent] 计费失败", err);
		return 0;
	}
}

async function executeTeamRun(
	env: AppEnv,
	user: User,
	run: AgentRun,
	params: TeamRunParams,
): Promise<AgentRun> {
	const r = repo(env);
	const { team, goal, model: modelName } = params;
	const roles = parseRoles(team);
	const rolePrompt = (name: string) =>
		roles.find((role) => role.name === name)?.prompt ??
		`你是团队中的「${name}」，请专业、简洁地完成分到的子任务。`;
	const usage = emptyUsage();
	let steps: PlanStep[] = [];
	let finalText: string | null = null;
	let failure: string | null = null;
	let canceled = false;

	const isCanceled = async () =>
		(await r.agentRuns.findById(run.id))?.status === "canceled";

	const finishCanceled = async (): Promise<AgentRun> => {
		const cost = await billAgentUsage(env, user, modelName, usage);
		const update: Partial<AgentRun> = { cost_micros: cost };
		if (steps.length > 0) update.plan = JSON.stringify(steps);
		if (finalText !== null) update.result = finalText;
		await r.agentRuns.update(run.id, update).catch((err) => {
			console.error("[Agent] 保存取消状态失败", err);
		});
		return (await r.agentRuns.findById(run.id)) ?? { ...run, ...update };
	};

	try {
		if (await isCanceled()) {
			canceled = true;
			return await finishCanceled();
		}

		let tasks = normalizePlan(params.plan, roles);
		if (tasks.length === 0) {
			const planned = await planTasksWithUsage(env, modelName, team, goal);
			addUsage(usage, planned.usage);
			tasks = planned.tasks;
		}
		if (await isCanceled()) {
			canceled = true;
			return await finishCanceled();
		}

		steps = tasks.slice(0, MAX_RUN_TASKS).map((task, index) => ({
			id: `step-${index + 1}`,
			role: task.role,
			task: task.task,
			status: "pending" as const,
			output: "",
		}));
		await r.agentRuns.update(run.id, { plan: JSON.stringify(steps) });

		for (let i = 0; i < steps.length; i += AGENT_BATCH_SIZE) {
			if (await isCanceled()) {
				canceled = true;
				break;
			}
			const batch = steps.slice(i, i + AGENT_BATCH_SIZE);
			for (const step of batch) step.status = "running";
			await r.agentRuns.update(run.id, { plan: JSON.stringify(steps) });
			const results = await Promise.all(
				batch.map(async (step) => {
					try {
						const out = await complete(env, modelName, [
							{ role: "system", content: rolePrompt(step.role) },
							{
								role: "user",
								content: `总目标：${goal}\n你负责的子任务：${step.task}\n请给出可执行的结果。`,
							},
						]);
						return { step, out };
					} catch (err) {
						return { step, error: errorMessage(err) };
					}
				}),
			);
			for (const item of results) {
				if (item.out) {
					item.step.status = "succeeded";
					item.step.output = item.out.text;
					item.step.error = undefined;
					addUsage(usage, item.out);
				} else {
					item.step.status = "failed";
					item.step.error = item.error ?? "未知错误";
				}
			}
			await r.agentRuns.update(run.id, { plan: JSON.stringify(steps) });
		}

		if (await isCanceled()) canceled = true;
		if (!canceled) {
			const succeeded = steps.filter((step) => step.status === "succeeded");
			const failed = steps.filter((step) => step.status === "failed");
			if (succeeded.length === 0) {
				failure = `所有成员均执行失败${
					failed.length > 0
						? `：${failed
								.map((step) => `${step.role}（${step.error ?? "未知错误"}）`)
								.join("；")}`
						: ""
				}`;
			} else {
				try {
					const summaryInput = succeeded
						.map(
							(step) =>
								`## ${step.role}\n任务：${step.task}\n结果：${step.output}`,
						)
						.join("\n\n");
					const final = await complete(env, modelName, [
						{
							role: "system",
							content:
								"你是团队负责人。请把各成员的结果整合成一份面向用户的最终答复，去除重复、标注关键结论。",
						},
						{
							role: "user",
							content: `总目标：${goal}\n\n成员产出：\n${summaryInput}`,
						},
					]);
					addUsage(usage, final);
					finalText = final.text;
					if (failed.length > 0) {
						failure = `部分成员执行失败：${failed
							.map((step) => step.role)
							.join("、")}`;
					}
				} catch (err) {
					failure = `汇总失败：${errorMessage(err)}`;
				}
			}
		}
	} catch (err) {
		failure = errorMessage(err);
	}

	if (!canceled && (await isCanceled())) canceled = true;
	const cost = await billAgentUsage(env, user, modelName, usage);
	const planJson = steps.length > 0 ? JSON.stringify(steps) : null;

	if (canceled) {
		const update: Partial<AgentRun> = { cost_micros: cost };
		if (planJson) update.plan = planJson;
		if (finalText !== null) update.result = finalText;
		await r.agentRuns.update(run.id, update).catch((err) => {
			console.error("[Agent] 保存取消状态失败", err);
		});
		return (await r.agentRuns.findById(run.id)) ?? { ...run, ...update };
	}

	await r.agentRuns.update(run.id, {
		...(planJson ? { plan: planJson } : {}),
		result: finalText,
		cost_micros: cost,
	});
	const updated = await r.agentRuns.updateIfRunning(run.id, {
		status: failure ? "failed" : "succeeded",
		error_message: failure,
	});
	if (!updated) {
		const current = await r.agentRuns.findById(run.id);
		if (!current)
			throw new ApiError(502, "agent_failed", failure ?? "运行状态丢失");
		return current;
	}
	if (failure) throw new ApiError(502, "agent_failed", failure);
	return updated;
}

/** 创建运行并返回后台执行句柄；done 失败时会 reject */
export async function startTeamRun(
	env: AppEnv,
	user: User,
	params: TeamRunParams,
): Promise<{ run: AgentRun; done: Promise<AgentRun> }> {
	const run = await repo(env).agentRuns.create({
		team_id: params.team.id,
		user_id: user.id,
		goal: params.goal,
		model: params.model,
	});
	return { run, done: executeTeamRun(env, user, run, params) };
}

/** 创建并同步执行一次团队运行 */
export async function runTeam(
	env: AppEnv,
	user: User,
	params: TeamRunParams,
): Promise<AgentRun> {
	const { done } = await startTeamRun(env, user, params);
	return done;
}
