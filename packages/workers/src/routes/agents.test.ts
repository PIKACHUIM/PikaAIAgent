import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, AgentTeam, User } from "../db/types";
import type { AppEnv } from "../env";
import { agentRoutes } from "./agents";

vi.mock("../middleware/auth", () => ({
	requireAuth: async (c: any, next: () => Promise<void>) => {
		const id = c.req.header("x-test-user") ?? "owner";
		c.set("user", {
			id,
			role: c.req.header("x-test-role") ?? "user",
		});
		c.set("apiKeyId", null);
		await next();
	},
	repo: vi.fn(),
}));
vi.mock("../services/billing", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../services/billing")>();
	return { ...actual, assertCanSpend: vi.fn(async () => undefined) };
});
vi.mock("../services/agents", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../services/agents")>();
	return {
		...actual,
		planTasksWithUsage: vi.fn(),
		billAgentUsage: vi.fn(),
		startTeamRun: vi.fn(),
		runTeam: vi.fn(),
	};
});

import { repo } from "../middleware/auth";
import {
	billAgentUsage,
	planTasksWithUsage,
	runTeam,
	startTeamRun,
} from "../services/agents";
import { assertCanSpend } from "../services/billing";

const env = {} as AppEnv;
const owner = { id: "owner", role: "user" } as User;

function runRow(overrides: Partial<AgentRun> = {}): AgentRun {
	return {
		id: "run-1",
		team_id: "team-1",
		user_id: "owner",
		goal: "目标",
		model: "m",
		status: "running",
		plan: null,
		result: null,
		error_message: null,
		cost_micros: 0,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function createFakeRepo(initialRuns: AgentRun[] = []) {
	const teams = new Map<string, AgentTeam>();
	const runs = new Map(initialRuns.map((run) => [run.id, { ...run }]));
	const team: AgentTeam = {
		id: "team-1",
		user_id: "owner",
		name: "团队",
		description: "",
		roles: JSON.stringify([{ name: "工程师", prompt: "实现" }]),
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
	};
	teams.set(team.id, team);
	return {
		teams,
		runs,
		agentTeams: {
			list: vi.fn(async (userId: string) =>
				[...teams.values()].filter((item) => item.user_id === userId),
			),
			findById: vi.fn(async (id: string) => {
				const item = teams.get(id);
				return item ? { ...item } : null;
			}),
			create: vi.fn(
				async (data: {
					user_id: string;
					name: string;
					description?: string;
					roles: string;
				}) => {
					const now = "2026-01-01T00:00:00.000Z";
					const item: AgentTeam = {
						id: `team-${teams.size + 1}`,
						user_id: data.user_id,
						name: data.name,
						description: data.description ?? "",
						roles: data.roles,
						created_at: now,
						updated_at: now,
					};
					teams.set(item.id, item);
					return { ...item };
				},
			),
			update: vi.fn(async (id: string, data: Partial<AgentTeam>) => {
				const item = teams.get(id)!;
				Object.assign(item, data);
				return { ...item };
			}),
			delete: vi.fn(async (id: string) => {
				teams.delete(id);
			}),
		},
		agentRuns: {
			create: vi.fn(
				async (data: {
					team_id: string;
					user_id: string;
					goal: string;
					model: string;
				}) => {
					const item = runRow({
						id: `run-${runs.size + 1}`,
						team_id: data.team_id,
						user_id: data.user_id,
						goal: data.goal,
						model: data.model,
					});
					runs.set(item.id, item);
					return { ...item };
				},
			),
			listByUser: vi.fn(async (userId: string) =>
				[...runs.values()].filter((run) => {
					const team = teams.get(run.team_id);
					return run.user_id === userId || team?.user_id === userId;
				}),
			),
			findById: vi.fn(async (id: string) => {
				const run = runs.get(id);
				return run ? { ...run } : null;
			}),
			cancel: vi.fn(async (id: string, userId: string) => {
				const run = runs.get(id);
				if (!run || run.user_id !== userId || run.status !== "running")
					return null;
				run.status = "canceled";
				run.error_message = "运行已取消";
				return { ...run };
			}),
		},
	};
}

let fakeRepo = createFakeRepo();

beforeEach(() => {
	fakeRepo = createFakeRepo();
	vi.mocked(repo).mockReturnValue(fakeRepo as never);
	vi.mocked(assertCanSpend).mockClear();
	vi.mocked(assertCanSpend).mockResolvedValue(undefined);
	vi.mocked(planTasksWithUsage).mockReset();
	vi.mocked(billAgentUsage).mockReset();
	vi.mocked(startTeamRun).mockReset();
	vi.mocked(runTeam).mockReset();
	agentRoutes.onError((error, c) => {
		const status =
			"status" in error ? (error as { status: number }).status : 500;
		const code =
			"code" in error ? (error as { code: string }).code : "internal_error";
		return c.json({ code, message: error.message }, status as 400);
	});
});

function call(
	path: string,
	init: {
		method?: string;
		user?: string;
		role?: string;
		body?: unknown;
	} = {},
) {
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	if (init.user) headers["x-test-user"] = init.user;
	if (init.role) headers["x-test-role"] = init.role;
	return agentRoutes.request(
		path,
		{
			method: init.method ?? "GET",
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		},
		env,
	);
}

describe("Agent team routes", () => {
	it("validates and normalizes team roles on create and update", async () => {
		const bad = await call("/teams/team-1", {
			method: "PATCH",
			body: {
				roles: [
					{ name: "A", prompt: "1" },
					{ name: "A", prompt: "2" },
				],
			},
		});
		expect(bad.status).toBe(400);
		expect(((await bad.json()) as { code: string }).code).toBe("bad_request");

		const seven = Array.from({ length: 7 }, (_, i) => ({
			name: `R${i}`,
			prompt: "p",
		}));
		expect(
			(
				await call("/teams/team-1", {
					method: "PATCH",
					body: { roles: seven },
				})
			).status,
		).toBe(400);
		expect(
			(
				await call("/teams/team-1", {
					method: "PATCH",
					body: { roles: [{ name: "  ", prompt: "p" }] },
				})
			).status,
		).toBe(400);
		expect(
			(
				await call("/teams/team-1", {
					method: "PATCH",
					user: "other",
					body: { name: "越权" },
				})
			).status,
		).toBe(403);

		const updated = await call("/teams/team-1", {
			method: "PATCH",
			body: {
				name: " 新团队 ",
				roles: [
					{ name: " 产品经理 ", prompt: " 梳理需求 " },
					{ name: "工程师", prompt: " 实现 " },
				],
			},
		});
		expect(updated.status).toBe(200);
		expect(fakeRepo.teams.get("team-1")?.name).toBe("新团队");
		expect(JSON.parse(fakeRepo.teams.get("team-1")!.roles)).toEqual([
			{ name: "产品经理", prompt: "梳理需求" },
			{ name: "工程师", prompt: "实现" },
		]);

		expect(
			(
				await call("/teams", {
					method: "POST",
					body: { name: "新团队", roles: [] },
				})
			).status,
		).toBe(400);
		const created = await call("/teams", {
			method: "POST",
			body: { name: "默认团队", description: " d " },
		});
		expect(created.status).toBe(200);
		const createdJson = (await created.json()) as { team: AgentTeam };
		expect(JSON.parse(createdJson.team.roles)).toHaveLength(3);
	});

	it("validates run input, checks billing access and schedules async runs", async () => {
		const run = runRow({ id: "run-async" });
		vi.mocked(startTeamRun).mockResolvedValue({
			run,
			done: Promise.resolve(run),
		});
		expect(
			(
				await call("/teams/team-1/run", {
					method: "POST",
					body: { goal: "", model: "m" },
				})
			).status,
		).toBe(400);
		expect(
			(
				await call("/teams/team-1/run", {
					method: "POST",
					body: { goal: "g", model: "m", plan: [] },
				})
			).status,
		).toBe(400);
		expect(
			(
				await call("/teams/team-1/run", {
					method: "POST",
					body: {
						goal: "g",
						model: "m",
						plan: Array.from({ length: 5 }, () => ({
							role: "工程师",
							task: "t",
						})),
					},
				})
			).status,
		).toBe(400);

		const accepted = await call("/teams/team-1/run", {
			method: "POST",
			body: {
				goal: "目标",
				model: "m",
				plan: [{ role: "工程师", task: "实现" }],
				async: true,
			},
		});
		expect(accepted.status).toBe(202);
		expect(await accepted.json()).toEqual({ run });
		expect(assertCanSpend).toHaveBeenCalledWith(env, owner);
		expect(startTeamRun).toHaveBeenCalledWith(
			env,
			owner,
			expect.objectContaining({
				goal: "目标",
				model: "m",
				plan: [{ role: "工程师", task: "实现" }],
			}),
		);
		expect(runTeam).not.toHaveBeenCalled();

		const syncRun = runRow({ id: "run-sync", status: "succeeded" });
		vi.mocked(runTeam).mockResolvedValueOnce(syncRun);
		const sync = await call("/teams/team-1/run", {
			method: "POST",
			body: { goal: "目标", model: "m" },
		});
		expect(sync.status).toBe(200);
		expect(await sync.json()).toEqual({ run: syncRun });
		expect(assertCanSpend).toHaveBeenCalledTimes(2);
	});

	it("bills plan previews and returns fallback metadata", async () => {
		vi.mocked(planTasksWithUsage).mockResolvedValueOnce({
			tasks: [{ role: "工程师", task: "实现" }],
			usage: { promptTokens: 20, completionTokens: 8 },
			fallback: true,
		});
		vi.mocked(billAgentUsage).mockResolvedValueOnce(72);
		const res = await call("/teams/team-1/plan", {
			method: "POST",
			body: { goal: " 目标 ", model: " m " },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			tasks: [{ role: "工程师", task: "实现" }],
			fallback: true,
			cost_micros: 72,
		});
		expect(planTasksWithUsage).toHaveBeenCalledWith(
			expect.objectContaining({ invoke: expect.any(Function), cost: expect.any(Function) }),
			"m",
			expect.objectContaining({ id: "team-1" }),
			"目标",
		);
		expect(billAgentUsage).toHaveBeenCalledWith(env, owner, "m", {
			promptTokens: 20,
			completionTokens: 8,
		});
	});

	it("cancels owned running runs and enforces run access", async () => {
		fakeRepo = createFakeRepo([
			runRow({ id: "run-1", user_id: "owner", status: "running" }),
			runRow({ id: "run-2", user_id: "owner", status: "succeeded" }),
			runRow({ id: "run-3", user_id: "other", status: "running" }),
		]);
		fakeRepo.teams.get("team-1")!.user_id = "owner";
		vi.mocked(repo).mockReturnValue(fakeRepo as never);
		// 让其他用户的运行也能通过团队存在校验：仅测试归属判断
		fakeRepo.teams.set("team-other", {
			...fakeRepo.teams.get("team-1")!,
			id: "team-other",
			user_id: "other",
		});
		fakeRepo.runs.get("run-3")!.team_id = "team-other";

		expect(
			(
				await call("/runs/run-3/cancel", {
					method: "POST",
					user: "owner",
				})
			).status,
		).toBe(403);
		expect(
			(
				await call("/runs/run-2/cancel", {
					method: "POST",
					user: "owner",
				})
			).status,
		).toBe(400);
		const canceled = await call("/runs/run-1/cancel", {
			method: "POST",
			user: "owner",
		});
		expect(canceled.status).toBe(200);
		expect(((await canceled.json()) as { run: AgentRun }).run.status).toBe(
			"canceled",
		);
		const again = await call("/runs/run-1/cancel", {
			method: "POST",
			user: "owner",
		});
		expect(again.status).toBe(200);
		expect(((await again.json()) as { run: AgentRun }).run.status).toBe(
			"canceled",
		);

		expect(
			(
				await call("/runs/run-1", {
					user: "other",
				})
			).status,
		).toBe(403);
		expect(
			(
				await call("/runs/run-1", {
					user: "admin",
					role: "admin",
				})
			).status,
		).toBe(200);
	});
});
