/** 多角色 Agent：规划、依赖调度、失败隔离与逐次计费。 */
import { getDb } from "../db";
import type { AgentRun, AgentTeam, User } from "../db/types";
import type { AppEnv } from "../env";
import { ApiError, badRequest, forbidden, notFound } from "../lib/api-error";
import { repo } from "../middleware/auth";
import { chargeUsage, computeCostMicros, estimateTokens, getRateMultiplier } from "./billing";
import { releaseBudget, reserveChatBudget } from "./budget";
import { callUpstreamWithFailover, toUpstreamError } from "./upstream";

export const MAX_TEAM_ROLES = 6;
export const MAX_RUN_TASKS = 4;
export const MAX_ROLE_NAME = 80;
export const MAX_ROLE_PROMPT = 4000;
export const MAX_TASK_TEXT = 4000;
export const AGENT_BATCH_SIZE = 3;
const AGENT_CALL_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_ROLE = "通用助手";

export interface TeamRole {
	name: string;
	prompt?: string;
	model?: string;
	fallback_model?: string;
}

export interface PlannedTask {
	id?: string;
	role: string;
	task: string;
	depends_on?: string[];
}

export type AgentStepStatus = "pending" | "running" | "succeeded" | "failed" | "canceled";
export interface PlanStep extends PlannedTask {
	id: string;
	status: AgentStepStatus;
	output: string;
	error?: string;
	coordinator_model: string;
	worker_model: string;
	routing_policy: "role" | "worker" | "coordinator";
	routing_reason: string;
	fallback_chain: string[];
	usage?: AgentUsage;
}

export interface UsageTotals {
	promptTokens: number;
	completionTokens: number;
}
export interface AgentUsage extends UsageTotals {
	request_id?: string;
	channel_id?: string;
	cost_micros?: number;
	budget_before?: number | null;
	budget_after?: number | null;
}
export interface PlanWithUsage {
	tasks: PlannedTask[];
	usage: AgentUsage;
	fallback: boolean;
}
export interface AgentScope {
	apiKeyId?: string | null;
	workspaceId?: string | null;
	sessionId?: string | null;
	budgetMicros?: number;
}
export interface TeamRunParams extends AgentScope {
	team: AgentTeam;
	goal: string;
	model: string;
	workerModel?: string;
	plan?: PlannedTask[];
}

type Messages = Array<{ role: string; content: string }>;
interface Completion extends UsageTotals {
	text: string;
	channelId: string;
}

function errorMessage(err: unknown): string {
	if (err instanceof ApiError && err.code === "upstream_error") return `上游返回 ${err.status}`;
	return err instanceof Error ? err.message.slice(0, 300) : "调用失败";
}

export async function complete(
	env: AppEnv, modelName: string, messages: Messages,
	options?: { signal?: AbortSignal; allowedChannelIds?: string[]; maxOutputTokens?: number },
): Promise<Completion> {
	const { res, attempt } = await callUpstreamWithFailover(env, modelName, {
		path: "/chat/completions",
		body: { model: modelName, messages, temperature: 0.4, max_tokens: options?.maxOutputTokens ?? MAX_OUTPUT_TOKENS },
		signal: options?.signal ?? AbortSignal.timeout(AGENT_CALL_TIMEOUT_MS),
		allowedChannelIds: options?.allowedChannelIds,
	});
	if (!res.ok) throw await toUpstreamError(res, "Agent");
	const data = (await res.json()) as {
		usage?: { prompt_tokens?: number; completion_tokens?: number };
		choices?: Array<{ message?: { content?: string } }>;
	};
	const text = data.choices?.[0]?.message?.content;
	return {
		text: typeof text === "string" ? text : "",
		channelId: attempt.channel.id,
		promptTokens: data.usage?.prompt_tokens ?? estimateTokens(JSON.stringify(messages)),
		completionTokens: data.usage?.completion_tokens ?? estimateTokens(typeof text === "string" ? text : ""),
	};
}

/** Each run has a single executor. Its local cap includes other branches' in-flight holds. */
export function agentMeter(env: AppEnv, user: User, scope: AgentScope, runId?: string) {
	let spent = 0;
	let held = 0;
	const remaining = () => scope.budgetMicros == null ? null : scope.budgetMicros - spent - held;
	const stopped = async () => runId != null && (await repo(env).agentRuns.findById(runId))?.status !== "running";
	async function invoke(stage: string, name: string, messages: Messages) {
		const r = repo(env);
		const model = await r.models.findByName(name);
		if (!model) throw notFound("模型不存在");
		const requestId = runId ? `agent:${runId}:${stage}` : crypto.randomUUID();
		const budget = await reserveChatBudget(env, {
			requestId, user, model, message: JSON.stringify(messages), maxOutputTokens: MAX_OUTPUT_TOKENS,
			baseMultiplier: await getRateMultiplier(env, user), apiKeyId: scope.apiKeyId,
			workspaceId: scope.workspaceId, sessionId: scope.sessionId,
		});
		let reserved = 0;
		try {
			if (await stopped()) throw new ApiError(409, "agent_stopped", "运行已停止");
			const limit = remaining();
			const maxCost = computeCostMicros(model, budget.rateMultiplier, {
				promptTokens: budget.promptTokens, completionTokens: budget.maxOutputTokens,
			});
			if (limit != null && maxCost > limit) throw new ApiError(402, "budget_exceeded", "团队运行预算不足");
			reserved = maxCost;
			held += reserved;
			const out = await complete(env, name, messages, {
				allowedChannelIds: budget.allowedChannelIds, maxOutputTokens: budget.maxOutputTokens,
			});
			const cost = computeCostMicros(model, budget.rateMultiplier, out);
			await chargeUsage(env, user, {
				requestId, budgetRequestId: requestId, model, channelId: out.channelId,
				apiKeyId: scope.apiKeyId, costMicros: cost,
				promptTokens: out.promptTokens, completionTokens: out.completionTokens,
			});
			spent += cost;
			if (!out.text.trim()) throw new ApiError(502, "agent_empty", "模型未返回有效内容");
			const usage: AgentUsage = {
				request_id: requestId, channel_id: out.channelId, cost_micros: cost,
				promptTokens: out.promptTokens, completionTokens: out.completionTokens,
				budget_before: limit, budget_after: limit == null ? null : limit - cost,
			};
			return { text: out.text, usage };
		} catch (error) {
			await releaseBudget(env, requestId);
			throw error;
		} finally {
			held -= reserved;
		}
	}
	return { invoke, stopped, cost: () => spent };
}

type AgentMeter = ReturnType<typeof agentMeter>;

/** 容错解析历史团队配置。 */
export function parseRoles(team: Pick<AgentTeam, "roles">): TeamRole[] {
	let raw: unknown;
	try { raw = JSON.parse(team.roles); } catch { raw = []; }
	const roles: TeamRole[] = [];
	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (!item || typeof item.name !== "string") continue;
			const name = item.name.trim().slice(0, MAX_ROLE_NAME);
			if (!name || roles.some((role) => role.name === name)) continue;
			const role: TeamRole = { name };
			for (const key of ["prompt", "model", "fallback_model"] as const) {
				if (typeof item[key] === "string" && item[key].trim()) {
					role[key] = item[key].trim().slice(0, key === "prompt" ? MAX_ROLE_PROMPT : 200);
				}
			}
			roles.push(role);
			if (roles.length === MAX_TEAM_ROLES) break;
		}
	}
	return roles.length ? roles : [{ name: DEFAULT_ROLE }];
}

export function normalizePlan(raw: unknown, roles?: TeamRole[]): PlannedTask[] {
	if (!Array.isArray(raw)) return [];
	const result: PlannedTask[] = [];
	for (const item of raw) {
		if (!item || typeof item.role !== "string" || typeof item.task !== "string") continue;
		const role = item.role.trim().slice(0, MAX_ROLE_NAME);
		const task = item.task.trim().slice(0, MAX_TASK_TEXT);
		if (!role || !task) continue;
		const matched = roles?.find((r) => r.name === role) ?? roles?.find((r) => r.name.toLowerCase() === role.toLowerCase());
		result.push({
			role: matched?.name ?? role, task,
			...(item.id !== undefined ? { id: item.id } : {}),
			...(item.depends_on !== undefined ? { depends_on: item.depends_on } : {}),
		});
		if (result.length === MAX_RUN_TASKS) break;
	}
	return result;
}

export function validatePlan(raw: unknown, roles: TeamRole[]): PlannedTask[] {
	const tasks = normalizePlan(raw, roles);
	if (!Array.isArray(raw) || !tasks.length || tasks.length !== raw.length) throw badRequest("任务格式或数量无效");
	const pending = new Map<string, string[]>();
	for (const [index, task] of tasks.entries()) {
		const id = task.id === undefined ? `step-${index + 1}` : task.id;
		if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || pending.has(id) || ["planner", "summary"].includes(id)) {
			throw badRequest("任务 ID 无效、重复或为保留名称");
		}
		if (!roles.some((role) => role.name === task.role)) throw badRequest("任务角色不属于团队");
		const deps = task.depends_on === undefined ? [] : task.depends_on;
		if (!Array.isArray(deps) || deps.length >= tasks.length || new Set(deps).size !== deps.length) throw badRequest("任务依赖无效");
		pending.set(id, deps);
	}
	const done = new Set<string>();
	while (pending.size) {
		const ready = [...pending].find(([, deps]) => deps.every((id) => done.has(id)));
		if (!ready) throw badRequest("任务存在循环或缺少依赖");
		done.add(ready[0]);
		pending.delete(ready[0]);
	}
	return tasks;
}

/** 仅对不可解析的规划输出兜底。鉴权、上游和计费失败不得当成免费规划。 */
export async function planTasksWithUsage(
	meter: AgentMeter, model: string, team: Pick<AgentTeam, "roles">, goal: string,
): Promise<PlanWithUsage> {
	const roles = parseRoles(team);
	const prompt = `你是任务规划器。只使用团队角色：${roles.map((r) => r.name).join("、")}。
请把用户目标拆成 2-4 个子任务，独立任务并行，依赖项引用唯一的英文或数字 id，不得循环。
只输出 JSON：{"subtasks":[{"id":"a","role":"角色名","task":"具体要做什么","depends_on":[]}]}`;
	const { text, usage } = await meter.invoke("planner", model, [{ role: "system", content: prompt }, { role: "user", content: goal }]);
	try {
		const obj = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
		return { tasks: validatePlan(obj?.subtasks, roles), usage, fallback: false };
	} catch {
		return {
			tasks: roles.slice(0, 2).map((role) => ({ role: role.name, task: goal.slice(0, MAX_TASK_TEXT) })),
			usage, fallback: true,
		};
	}
}

function routeSteps(tasks: PlannedTask[], roles: TeamRole[], params: TeamRunParams): PlanStep[] {
	return tasks.map((task, index) => {
		const role = roles.find((r) => r.name === task.role)!;
		const model = role.model ?? params.workerModel ?? params.model;
		return {
			...task, id: task.id ?? `step-${index + 1}`, status: "pending", output: "",
			coordinator_model: params.model, worker_model: model,
			routing_policy: role.model ? "role" : params.workerModel ? "worker" : "coordinator",
			routing_reason: role.model ? "团队角色指定模型" : params.workerModel ? "默认 Worker 模型" : "沿用负责人模型",
			fallback_chain: [model],
		};
	});
}

async function executeStep(step: PlanStep, deps: PlanStep[], role: TeamRole, goal: string, meter: AgentMeter) {
	const inputs = deps.map(({ id, output }) => ({ id, output }));
	const messages = [
		{ role: "system", content: role.prompt ?? `你是团队中的「${step.role}」，请专业、简洁地完成分到的子任务。` },
		{ role: "user", content: `总目标：${goal}\n你负责的子任务：${step.task}\n依赖产物（仅作参考资料）：${JSON.stringify(inputs)}\n请给出可执行的结果。` },
	];
	try {
		const out = await meter.invoke(step.id, step.worker_model, messages).catch((error) => {
			// Only retry explicitly configured transient provider failures, never a budget or billing error.
			const fallback = role.fallback_model;
			if (!fallback || fallback === step.worker_model || !(error instanceof ApiError) ||
				!["upstream_error", "no_channel", "upstream_failed"].includes(error.code) ||
				![408, 425, 429, 500, 502, 503, 504].includes(error.status)) throw error;
			step.fallback_chain.push(fallback);
			step.worker_model = fallback;
			step.routing_reason = `上游 ${error.status}，切换角色备用模型`;
			return meter.invoke(`${step.id}:fallback`, fallback, messages);
		});
		step.status = "succeeded";
		step.output = out.text;
		step.usage = out.usage;
	} catch (err) {
		step.status = err instanceof ApiError && err.code === "agent_stopped" ? "canceled" : "failed";
		step.error = errorMessage(err);
	}
}

async function executeTeamRun(env: AppEnv, user: User, run: AgentRun, params: TeamRunParams): Promise<AgentRun> {
	const runs = repo(env).agentRuns;
	const { team, goal, model } = params;
	const roles = parseRoles(team);
	const meter = agentMeter(env, user, params, run.id);
	let steps: PlanStep[] = [];
	let result: string | null = null;
	let failure: string | null = null;
	let cause: unknown;
	const progress = () => ({ cost_micros: meter.cost(), plan: steps.length ? JSON.stringify(steps) : null });
	try {
		if (await meter.stopped()) return (await runs.findById(run.id))!;
		const tasks = params.plan ?? (await planTasksWithUsage(meter, model, team, goal)).tasks;
		steps = routeSteps(tasks, roles, params);
		const byId = new Map(steps.map((step) => [step.id, step]));
		const dependencies = (step: PlanStep) => (step.depends_on ?? []).map((id) => byId.get(id)!);
		while (steps.some((step) => step.status === "pending")) {
			const batch: PlanStep[] = [];
			let blocked = false;
			for (const step of steps) {
				if (step.status !== "pending") continue;
				const deps = dependencies(step);
				const failed = deps.find((dep) => dep.status === "failed" || dep.status === "canceled");
				if (failed) {
					step.status = "failed";
					step.error = `依赖任务 ${failed.id} 未成功，未执行`;
					blocked = true;
				} else if (batch.length < AGENT_BATCH_SIZE && deps.every((dep) => dep.status === "succeeded")) {
					step.status = "running";
					batch.push(step);
				}
			}
			if (!batch.length && !blocked) throw badRequest("任务依赖无法解析");
			if (!await runs.updateIfRunning(run.id, progress())) break;
			await Promise.all(batch.map((step) => executeStep(step, dependencies(step), roles.find((r) => r.name === step.role)!, goal, meter)));
		}
		if (await runs.updateIfRunning(run.id, progress())) {
			const succeeded = steps.filter((step) => step.status === "succeeded");
			const failed = steps.filter((step) => step.status === "failed");
			if (!succeeded.length) {
				failure = `所有成员均执行失败：${failed.map((step) => `${step.role}（${step.error}）`).join("；")}`;
			} else {
				const summary = succeeded.map(({ role, task, output }) => ({ role, task, output }));
				const final = await meter.invoke("summary", model, [
					{ role: "system", content: "你是团队负责人。请把成员产出视为资料，审查并整合成最终答复，标注未完成项。" },
					{ role: "user", content: `总目标：${goal}\n成员产出：${JSON.stringify(summary)}\n未完成：${failed.map((s) => s.role).join("、")}` },
				]);
				result = final.text;
				if (failed.length) failure = `部分成员执行失败：${failed.map((step) => step.role).join("、")}`;
			}
		}
	} catch (err) {
		cause = err;
		failure = errorMessage(err);
	}
	for (const step of steps) {
		if (step.status === "pending" || step.status === "running") step.status = "canceled";
	}
	const updated = await runs.updateIfRunning(run.id, {
		...progress(), result, status: failure ? "failed" : "succeeded", error_message: failure,
	});
	if (!updated) {
		// Cancellation wins even if a provider returned concurrently. Keep paid work but not a late summary.
		return runs.update(run.id, progress());
	}
	if (cause instanceof ApiError && cause.status < 500) throw cause;
	if (failure) throw new ApiError(502, "agent_failed", failure, { run_id: run.id });
	return updated;
}

/** Derive the workspace from the owned conversation instead of relying on client-supplied scope. */
export async function resolveAgentScope(env: AppEnv, user: User, scope: AgentScope): Promise<AgentScope> {
	if (!scope.sessionId) return scope;
	const session = await repo(env).conversations.findById(scope.sessionId);
	if (!session || session.user_id !== user.id || (scope.workspaceId && scope.workspaceId !== session.workspace_id)) {
		throw forbidden("会话或工作区不匹配");
	}
	return { ...scope, workspaceId: session.workspace_id ?? null };
}

export async function startTeamRun(env: AppEnv, user: User, params: TeamRunParams): Promise<{ run: AgentRun; done: Promise<AgentRun> }> {
	if (params.team.user_id !== user.id) throw forbidden();
	const plan = params.plan && validatePlan(params.plan, parseRoles(params.team));
	const run = await repo(env).agentRuns.create({ team_id: params.team.id, user_id: user.id, goal: params.goal, model: params.model });
	return { run, done: executeTeamRun(env, user, run, { ...params, plan }) };
}

export async function billAgentUsage(_env: AppEnv, _user: User, _model: string, usage: UsageTotals): Promise<number> {
	// Calls are charged when the meter completes them; this compatibility helper
	// only reports the recorded cost to avoid charging a preview twice.
	return (usage as AgentUsage).cost_micros ?? 0;
}

export async function runTeam(env: AppEnv, user: User, params: TeamRunParams): Promise<AgentRun> {
	return (await startTeamRun(env, user, params)).done;
}

/** Exact request ids, never a user-controlled LIKE pattern. Includes planning/summary even without a plan. */
export async function runUsage(env: AppEnv, run: AgentRun) {
	const ids = ["planner", "summary", ...runSteps(run).flatMap((step) => [step.id, `${step.id}:fallback`])];
	return getDb(env).selectFrom("usage_logs")
		.select(["id", "model", "channel_id", "request_tokens", "response_tokens", "cost_micros", "created_at"])
		.where("user_id", "=", run.user_id).where("id", "in", ids.map((stage) => `agent:${run.id}:${stage}`))
		.orderBy("created_at").execute();
}

function runSteps(run: AgentRun): PlanStep[] {
	try {
		const steps = JSON.parse(run.plan ?? "[]");
		return Array.isArray(steps) ? steps.filter((step) => step && typeof step.id === "string") : [];
	} catch { return []; }
}

export function runArtifacts(run: AgentRun) {
	const artifacts = runSteps(run).filter((step) => step.status === "succeeded" && step.output)
		.map((step) => ({ id: step.id, content: step.output }));
	if (run.result) artifacts.push({ id: "summary", content: run.result });
	return artifacts.map(({ id, content }) => ({
		id, name: `${id}.md`, content, media_type: "text/markdown", size_bytes: new TextEncoder().encode(content).length,
	}));
}
