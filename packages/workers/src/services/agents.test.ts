import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, AgentTeam, User } from "../db/types";
import type { AppEnv } from "../env";

vi.mock("../middleware/auth", () => ({ repo: vi.fn() }));
vi.mock("./billing", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./billing")>();
	return {
		...actual,
		getRateMultiplier: vi.fn(async () => 1),
		chargeUsage: vi.fn(async () => undefined),
	};
});
vi.mock("./budget", () => ({
	reserveChatBudget: vi.fn(async () => ({
		promptTokens: 0,
		maxOutputTokens: 4096,
		rateMultiplier: 1,
		allowedChannelIds: ["channel-1"],
	})),
	releaseBudget: vi.fn(async () => undefined),
}));
vi.mock("./upstream", () => ({
	callUpstreamWithFailover: vi.fn(),
	toUpstreamError: vi.fn(async (res: Response, label: string) => {
		return new Error(`${label} ${res.status}`);
	}),
}));

import { repo } from "../middleware/auth";
import {
	type PlanStep,
	type TeamRole,
	agentMeter,
	billAgentUsage,
	complete,
	normalizePlan,
	parseRoles,
	planTasksWithUsage,
	runTeam,
	startTeamRun,
} from "./agents";
import { chargeUsage } from "./billing";
import { releaseBudget, reserveChatBudget } from "./budget";
import { callUpstreamWithFailover } from "./upstream";

const env = { DB: {} } as AppEnv;
const user = {
	id: "u1",
	role: "user",
	group_id: null,
	balance_micros: 10_000_000,
} as User;
const modelRow = {
	enabled: 1,
	capabilities: '{"chat":true}',
	name: "test-model",
	channel_id: "channel-1",
	input_price_per_m_tokens: 2_000_000,
	output_price_per_m_tokens: 4_000_000,
	per_request_price: null,
};

function team(
	roles: TeamRole[] = [
		{ name: "产品经理", prompt: "prompt-产品经理" },
		{ name: "工程师", prompt: "prompt-工程师" },
		{ name: "评审", prompt: "prompt-评审" },
	],
): AgentTeam {
	return {
		id: "team-1",
		user_id: user.id,
		name: "测试团队",
		description: "",
		roles: JSON.stringify(roles),
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
	};
}

function completion(content: string, promptTokens = 10, completionTokens = 5) {
	return {
		res: Response.json({
			choices: [{ message: { content } }],
			usage: {
				prompt_tokens: promptTokens,
				completion_tokens: completionTokens,
			},
		}),
		attempt: { channel: { id: "channel-1" } },
	};
}

function createFakeRepo() {
	const runs = new Map<string, AgentRun>();
	let sequence = 0;
	return {
		runs,
		models: {
			findByName: vi.fn(async (name: string) =>
				name === modelRow.name ? modelRow : null,
			),
		},
		agentRuns: {
			create: vi.fn(
				async (data: {
					team_id: string;
					user_id: string;
					goal: string;
					model: string;
				}) => {
					const now = "2026-01-01T00:00:00.000Z";
					const run: AgentRun = {
						id: `run-${++sequence}`,
						team_id: data.team_id,
						user_id: data.user_id,
						goal: data.goal,
						model: data.model,
						status: "running",
						plan: null,
						result: null,
						error_message: null,
						cost_micros: 0,
						created_at: now,
						updated_at: now,
					};
					runs.set(run.id, run);
					return { ...run };
				},
			),
			update: vi.fn(async (id: string, data: Partial<AgentRun>) => {
				const current = runs.get(id);
				if (!current) throw new Error("missing run");
				Object.assign(current, data);
				return { ...current };
			}),
			updateIfRunning: vi.fn(async (id: string, data: Partial<AgentRun>) => {
				const current = runs.get(id);
				if (!current || current.status !== "running") return null;
				Object.assign(current, data);
				return { ...current };
			}),
			cancel: vi.fn(async (id: string, userId: string) => {
				const current = runs.get(id);
				if (
					!current ||
					current.user_id !== userId ||
					current.status !== "running"
				)
					return null;
				current.status = "canceled";
				current.error_message = "运行已取消";
				return { ...current };
			}),
			findById: vi.fn(async (id: string) => {
				const run = runs.get(id);
				return run ? { ...run } : null;
			}),
		},
	};
}

let fakeRepo = createFakeRepo();
const upstream = vi.mocked(callUpstreamWithFailover);
const charge = vi.mocked(chargeUsage);

beforeEach(() => {
	fakeRepo = createFakeRepo();
	vi.mocked(repo).mockReturnValue(fakeRepo as never);
	upstream.mockReset();
	charge.mockReset();
	charge.mockResolvedValue(undefined);
	vi.mocked(repo).mockClear();
	vi.mocked(reserveChatBudget).mockReset().mockResolvedValue({
		promptTokens: 1,
		maxOutputTokens: 4096,
		rateMultiplier: 1,
		allowedChannelIds: ["channel-1"],
	} as never);
	vi.mocked(releaseBudget).mockReset().mockResolvedValue(undefined);
});

function planText(...tasks: Array<{ role: string; task: string }>) {
	return JSON.stringify({ subtasks: tasks });
}

describe("Agent plan parsing", () => {
	it("normalizes roles and plans with trimming, deduplication and limits", () => {
		expect(
			parseRoles({
				roles: JSON.stringify([
					{ name: " A ", prompt: " p " },
					{ name: "A", prompt: "duplicate" },
					{ name: "  ", prompt: "empty" },
					{ name: "B" },
				]),
			}),
		).toEqual([{ name: "A", prompt: "p" }, { name: "B" }]);
		expect(parseRoles({ roles: "not-json" })).toEqual([{ name: "通用助手" }]);
		const many = Array.from({ length: 8 }, (_, i) => ({ name: `R${i}` }));
		expect(parseRoles({ roles: JSON.stringify(many) })).toHaveLength(6);

		const roles = [
			{ name: "Product", prompt: "p" },
			{ name: "Engineer", prompt: "e" },
		];
		const plan = normalizePlan(
			[
				{ role: "engineer", task: "  build  " },
				{ role: "Product", task: "" },
				null,
				{ role: "Product", task: "define" },
				{ role: "Reviewer", task: "review" },
				{ role: "Product", task: "extra" },
				{ role: "Product", task: "over limit" },
			],
			roles,
		);
		expect(plan).toEqual([
			{ role: "Engineer", task: "build" },
			{ role: "Product", task: "define" },
			{ role: "Reviewer", task: "review" },
			{ role: "Product", task: "extra" },
		]);
	});

	it("parses fenced planner JSON and keeps planning usage", async () => {
		upstream.mockResolvedValueOnce(
			completion(
				`\`\`\`json\n${planText(
					{ role: "工程师", task: "实现接口" },
					{ role: "产品经理", task: "整理验收" },
				)}\n\`\`\``,
				30,
				12,
			) as never,
		);
		const result = await planTasksWithUsage(
			agentMeter(env, user, {}),
			modelRow.name,
			team(),
			"完成新功能",
		);
		expect(result).toMatchObject({
			fallback: false,
			usage: { promptTokens: 30, completionTokens: 12 },
			tasks: [
				{ role: "工程师", task: "实现接口" },
				{ role: "产品经理", task: "整理验收" },
			],
		});
	});

	it("falls back to roles on invalid JSON and preserves consumed usage", async () => {
		upstream.mockResolvedValueOnce(completion("not json", 20, 7) as never);
		const result = await planTasksWithUsage(agentMeter(env, user, {}), modelRow.name, team(), "目标");
		expect(result.fallback).toBe(true);
		expect(result.usage).toMatchObject({ promptTokens: 20, completionTokens: 7, cost_micros: 68 });
		expect(charge).toHaveBeenCalledTimes(1);
		expect(result.tasks).toEqual([
			{ role: "产品经理", task: "目标" },
			{ role: "工程师", task: "目标" },
		]);
	});

	it("propagates planner failures and releases the hold without charging", async () => {
		upstream.mockRejectedValueOnce(new Error("upstream down"));
		await expect(planTasksWithUsage(agentMeter(env, user, {}), modelRow.name, team(), "目标"))
			.rejects.toThrow("upstream down");
		expect(releaseBudget).toHaveBeenCalledWith(env, vi.mocked(reserveChatBudget).mock.calls[0][1].requestId);
		expect(charge).not.toHaveBeenCalled();
	});

	it("does not fall back or call upstream if the planner budget is rejected", async () => {
		vi.mocked(reserveChatBudget).mockRejectedValueOnce(new Error("budget exceeded"));
		await expect(planTasksWithUsage(agentMeter(env, user, {}), modelRow.name, team(), "目标"))
			.rejects.toThrow("budget exceeded");
		expect(reserveChatBudget).toHaveBeenCalledWith(env, expect.objectContaining({ user, model: modelRow }));
		expect(upstream).not.toHaveBeenCalled();
		expect(charge).not.toHaveBeenCalled();
	});
});

describe("Agent team execution", () => {
	it("runs batches of three, maps duplicate tasks by index, aggregates and bills", async () => {
		let active = 0;
		let maxActive = 0;
		upstream.mockImplementation(async (_env, _model, opts) => {
			const messages = (opts.body as { messages: Array<{ content: string }> })
				.messages;
			const system = messages[0]?.content ?? "";
			if (system.includes("团队负责人")) {
				return completion("最终汇总", 20, 10) as never;
			}
			active++;
			maxActive = Math.max(maxActive, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active--;
			const role = system.replace(/^prompt-/, "");
			return completion(`output-${role}`, 10, 5) as never;
		});
		const plan = [
			{ role: "产品经理", task: "同一任务" },
			{ role: "工程师", task: "同一任务" },
			{ role: "评审", task: "同一任务" },
			{ role: "工程师", task: "第四个任务" },
		];
		const run = await runTeam(env, user, {
			team: team(),
			goal: "总目标",
			model: modelRow.name,
			plan,
		});
		expect(maxActive).toBe(3);
		expect(run.status).toBe("succeeded");
		expect(run.result).toBe("最终汇总");
		expect(run.error_message).toBeNull();
		expect(run.cost_micros).toBe(240);
		const steps = JSON.parse(run.plan ?? "[]") as PlanStep[];
		expect(steps).toHaveLength(4);
		expect(steps.every((step) => step.status === "succeeded")).toBe(true);
		expect(steps.map((step) => step.role)).toEqual([
			"产品经理",
			"工程师",
			"评审",
			"工程师",
		]);
		expect(steps.map((step) => step.output)).toEqual([
			"output-产品经理",
			"output-工程师",
			"output-评审",
			"output-工程师",
		]);
		expect(reserveChatBudget).toHaveBeenCalledTimes(5);
		expect(charge).toHaveBeenCalledTimes(5);
		const charges = charge.mock.calls.map(([, , usage]) => usage);
		expect(charges.map((usage) => usage.costMicros)).toEqual([40, 40, 40, 40, 80]);
		expect(charges.map((usage) => usage.budgetRequestId)).toEqual(
			vi.mocked(reserveChatBudget).mock.calls.map(([, request]) => request.requestId),
		);
	});

	it("includes planner usage in the run cost when no plan is supplied", async () => {
		upstream
			.mockResolvedValueOnce(
				completion(
					planText(
						{ role: "工程师", task: "任务一" },
						{ role: "评审", task: "任务二" },
					),
					50,
					20,
				) as never,
			)
			.mockResolvedValueOnce(completion("out1", 10, 5) as never)
			.mockResolvedValueOnce(completion("out2", 10, 5) as never)
			.mockResolvedValueOnce(completion("summary", 20, 10) as never);
		const run = await runTeam(env, user, {
			team: team(),
			goal: "目标",
			model: modelRow.name,
		});
		expect(run.status).toBe("succeeded");
		expect(run.result).toBe("summary");
		expect(run.cost_micros).toBe(
			(50 + 10 + 10 + 20) * 2 + (20 + 5 + 5 + 10) * 4,
		);
		expect(charge).toHaveBeenCalledTimes(4);
		expect(charge.mock.calls[0][2]).toMatchObject({ requestId: `agent:${run.id}:planner`, costMicros: 180 });
	});

	it("isolates partial failures, still summarizes, bills consumed usage and records step errors", async () => {
		upstream.mockImplementation(async (_env, _model, opts) => {
			const system =
				(opts.body as { messages: Array<{ content: string }> }).messages[0]
					?.content ?? "";
			if (system.includes("团队负责人")) {
				return completion("部分汇总", 20, 10) as never;
			}
			if (system.includes("评审")) throw new Error("review failed");
			return completion("ok", 10, 5) as never;
		});
		await expect(
			runTeam(env, user, {
				team: team(),
				goal: "目标",
				model: modelRow.name,
				plan: [
					{ role: "工程师", task: "实现" },
					{ role: "评审", task: "评审" },
				],
			}),
		).rejects.toMatchObject({ status: 502, code: "agent_failed" });
		const run = [...fakeRepo.runs.values()][0]!;
		expect(run.status).toBe("failed");
		expect(run.result).toBe("部分汇总");
		expect(run.error_message).toContain("部分成员执行失败");
		expect(run.error_message).toContain("评审");
		const steps = JSON.parse(run.plan ?? "[]") as PlanStep[];
		expect(steps.map((step) => step.status)).toEqual(["succeeded", "failed"]);
		expect(steps[1]?.error).toBe("review failed");
		expect(run.cost_micros).toBe(120);
		expect(charge).toHaveBeenCalledTimes(2);
		expect(releaseBudget).toHaveBeenCalledWith(env, `agent:${run.id}:step-2`);
	});

	it("marks the run failed without calling summary when all members fail", async () => {
		upstream.mockRejectedValue(new Error("all down"));
		await expect(
			runTeam(env, user, {
				team: team(),
				goal: "目标",
				model: modelRow.name,
				plan: [{ role: "工程师", task: "实现" }],
			}),
		).rejects.toMatchObject({ status: 502, code: "agent_failed" });
		expect(upstream).toHaveBeenCalledTimes(1);
		const run = [...fakeRepo.runs.values()][0]!;
		expect(run.status).toBe("failed");
		expect(run.result).toBeNull();
		expect(run.error_message).toContain("所有成员均执行失败");
		expect(charge).not.toHaveBeenCalled();
	});

	it("bills planning usage on preview independently", async () => {
		upstream.mockResolvedValueOnce(
			completion(planText({ role: "工程师", task: "x" }), 25, 9) as never,
		);
		const planned = await planTasksWithUsage(
			agentMeter(env, user, {}),
			modelRow.name,
			team(),
			"目标",
		);
		const cost = await billAgentUsage(env, user, modelRow.name, planned.usage);
		expect(cost).toBe(25 * 2 + 9 * 4);
		expect(charge).toHaveBeenCalledTimes(1);
	});

	it("stops between phases when canceled and preserves consumed cost", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const startedPromise = new Promise<void>((resolve) => {
			started = resolve;
		});
		upstream.mockImplementation(async (_env, _model, opts) => {
			const system =
				(opts.body as { messages: Array<{ content: string }> }).messages[0]
					?.content ?? "";
			if (system.includes("团队负责人")) {
				throw new Error("summary should not run");
			}
			started();
			await gate;
			return completion("done", 10, 5) as never;
		});
		const { run, done } = await startTeamRun(env, user, {
			team: team(),
			goal: "目标",
			model: modelRow.name,
			plan: [
				{ role: "工程师", task: "实现" },
				{ role: "评审", task: "评审" },
			],
		});
		await startedPromise;
		await fakeRepo.agentRuns.cancel(run.id, user.id);
		release();
		const final = await done;
		expect(final.status).toBe("canceled");
		expect(final.result).toBeNull();
		expect(upstream).toHaveBeenCalledTimes(2);
		expect(charge).toHaveBeenCalledTimes(2);
		expect(final.cost_micros).toBe(2 * (10 * 2 + 5 * 4));
		const steps = JSON.parse(final.plan ?? "[]") as PlanStep[];
		expect(steps.map((step) => step.status)).toEqual([
			"succeeded",
			"succeeded",
		]);
		expect(final.error_message).toBe("运行已取消");
	});
});

describe("complete", () => {
	it("wraps upstream errors", async () => {
		upstream.mockResolvedValueOnce({
			res: new Response(null, { status: 503 }),
			attempt: { channel: { id: "c" } },
		} as never);
		await expect(
			complete(env, modelRow.name, [{ role: "user", content: "hi" }]),
		).rejects.toThrow("Agent 503");
	});
});
