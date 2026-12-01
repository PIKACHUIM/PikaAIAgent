/**
 * 多角色 Agent：目标拆解、并行执行、汇总
 */

import type { AppEnv } from "../env";
import type { AgentRun, AgentTeam, User } from "../db/types";
import { repo } from "../middleware/auth";
import { ApiError } from "../lib/api-error";
import { chargeUsage, computeCostMicros, estimateTokens, getRateMultiplier } from "./billing";
import { callUpstream, resolveUpstream, toUpstreamError } from "./upstream";

export interface TeamRole {
	name: string;
	prompt?: string;
}

export interface PlannedTask {
	role: string;
	task: string;
}

interface Completion {
	text: string;
	promptTokens: number;
	completionTokens: number;
}

export async function complete(
	env: AppEnv,
	modelName: string,
	messages: Array<{ role: string; content: string }>,
): Promise<Completion> {
	const upstream = await resolveUpstream(env, modelName);
	const res = await callUpstream({
		baseUrl: upstream.baseUrl,
		apiKey: upstream.apiKey,
		path: "/chat/completions",
		body: { model: upstream.model.name, messages, temperature: 0.4 },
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

function parseRoles(team: AgentTeam): TeamRole[] {
	try {
		const roles = JSON.parse(team.roles) as TeamRole[];
		return Array.isArray(roles) && roles.length > 0
			? roles.slice(0, 6)
			: [{ name: "通用助手" }];
	} catch {
		return [{ name: "通用助手" }];
	}
}

/** 拆解目标为子任务；模型返回非法 JSON 时按角色兜底 */
export async function planTasks(
	env: AppEnv,
	model: string,
	team: AgentTeam,
	goal: string,
): Promise<PlannedTask[]> {
	const roles = parseRoles(team);
	const prompt = `你是任务规划器。团队角色：${roles.map((r) => r.name).join("、")}。
请把用户目标拆成 2-4 个子任务，每个子任务指定一个角色。
只输出 JSON：{"subtasks":[{"role":"角色名","task":"具体要做什么"}]}
用户目标：${goal}`;
	try {
		const out = await complete(env, model, [{ role: "user", content: prompt }]);
		const match = out.text.match(/\{[\s\S]*\}/);
		if (match) {
			const parsed = JSON.parse(match[0]) as { subtasks?: PlannedTask[] };
			const tasks = (parsed.subtasks ?? [])
				.filter((t) => t && t.role && t.task)
				.slice(0, 4);
			if (tasks.length > 0) return tasks;
		}
	} catch (err) {
		console.error("[Agent] 规划失败，使用兜底方案", err);
	}
	return roles.slice(0, 2).map((r) => ({ role: r.name, task: goal }));
}

/** 创建并同步执行一次团队运行 */
export async function runTeam(
	env: AppEnv,
	user: User,
	params: {
		team: AgentTeam;
		goal: string;
		model: string;
		plan?: PlannedTask[];
	},
): Promise<AgentRun> {
	const r = repo(env);
	const { team, goal, model: modelName } = params;
	const run = await r.agentRuns.create({
		team_id: team.id,
		user_id: user.id,
		goal,
		model: modelName,
	});

	try {
		const roles = parseRoles(team);
		const rolePrompt = (name: string) =>
			roles.find((x) => x.name === name)?.prompt ??
			`你是团队中的「${name}」，请专业、简洁地完成分到的子任务。`;

		const tasks =
			params.plan && params.plan.length > 0
				? params.plan.filter((t) => t.role && t.task).slice(0, 4)
				: await planTasks(env, modelName, team, goal);
		const plan = tasks.map((t) => ({ ...t, output: "" }));
		await r.agentRuns.update(run.id, { plan: JSON.stringify(plan) });

		let promptTokens = 0;
		let completionTokens = 0;

		// 分批并发（每批 3 个），避免超出上游并发/Worker 限制
		for (let i = 0; i < tasks.length; i += 3) {
			const batch = tasks.slice(i, i + 3);
			const results = await Promise.all(
				batch.map(async (task) => {
					const out = await complete(env, modelName, [
						{ role: "system", content: rolePrompt(task.role) },
						{
							role: "user",
							content: `总目标：${goal}\n你负责的子任务：${task.task}\n请给出可执行的结果。`,
						},
					]);
					return { task, out };
				}),
			);
			for (const { task, out } of results) {
				const idx = plan.findIndex((p) => p.task === task.task && p.role === task.role);
				if (idx >= 0) plan[idx].output = out.text;
				promptTokens += out.promptTokens;
				completionTokens += out.completionTokens;
			}
		}

		const summaryInput = plan
			.map((p) => `## ${p.role}\n任务：${p.task}\n结果：${p.output}`)
			.join("\n\n");
		const final = await complete(env, modelName, [
			{
				role: "system",
				content:
					"你是团队负责人。请把各成员的结果整合成一份面向用户的最终答复，去除重复、标注关键结论。",
			},
			{ role: "user", content: `总目标：${goal}\n\n成员产出：\n${summaryInput}` },
		]);
		promptTokens += final.promptTokens;
		completionTokens += final.completionTokens;

		const model = await r.models.findByName(modelName);
		let cost = 0;
		if (model) {
			const multiplier = await getRateMultiplier(env, user);
			cost = computeCostMicros(model, multiplier, { promptTokens, completionTokens });
			await chargeUsage(env, user, {
				model,
				channelId: model.channel_id,
				promptTokens,
				completionTokens,
				costMicros: cost,
			}).catch((err) => console.error("[Agent] 计费失败", err));
		}

		return r.agentRuns.update(run.id, {
			status: "succeeded",
			plan: JSON.stringify(plan),
			result: final.text,
			cost_micros: cost,
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		await r.agentRuns.update(run.id, {
			status: "failed",
			error_message: message,
		});
		throw new ApiError(502, "agent_failed", message);
	}
}
