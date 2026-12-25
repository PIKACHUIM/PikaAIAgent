import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../env";
import { callUpstreamWithFailover } from "../services/upstream";
import { runRoutines } from "../services/routines";
import { agentRoutes } from "./agents";
import { automationsRoutes } from "./workbench";

vi.mock("../middleware/auth", async (original) => ({
	...await original<typeof import("../middleware/auth")>(),
	requireAuth: async (c: any, next: () => Promise<void>) => {
		const id = c.req.header("x-user") ?? "owner";
		c.set("user", db.prepare("SELECT * FROM users WHERE id=?").get(id));
		c.set("apiKeyId", c.req.header("x-key") ?? null);
		await next();
	},
}));
vi.mock("../services/upstream", () => ({ callUpstreamWithFailover: vi.fn() }));

// A transient D1-shaped adapter runs the real reservation, settlement and claim SQL.
const db = new DatabaseSync(":memory:");
const env = {
	DB: {
		prepare(query: string) {
			const stmt = db.prepare(query);
			return { bind: (...args: (number | string | null)[]) => ({
				all: () => ({ results: stmt.all(...args), success: true, meta: {} }),
			}) };
		},
		async batch(stmts: { all: () => unknown }[]) {
			db.exec("BEGIN");
			try {
				const results = stmts.map((stmt) => stmt.all());
				db.exec("COMMIT");
				return results;
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
	},
} as unknown as AppEnv;
const upstream = vi.mocked(callUpstreamWithFailover);
const now = Date.parse("2026-04-03T12:00:00.000Z");
const runPath = "/teams/team/run";
const basicRun = { model: "lead", goal: "交付", worker_model: "small" };
const plan = [
	{ id: "review", role: "审校", task: "评审", depends_on: ["build"] },
	{ id: "build", role: "实现", task: "执行" },
];

function completion(content: string, channel = "provider") {
	return {
		res: Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }),
		attempt: { channel: { id: channel } },
	} as never;
}
function request(path: string, body?: unknown, headers: Record<string, string> = {}, method = body ? "POST" : "GET") {
	const app = path.startsWith("/auto") ? automationsRoutes : agentRoutes;
	return app.request(path.replace(/^\/auto/, ""), { method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }, env);
}

beforeAll(() => {
	for (const file of ["0001_init", "0006_notes_tasks_memory", "0007_agents", "0014_billing_settlement", "0016_budgets"]) {
		db.exec(readFileSync(new URL(`../../migrations/${file}.sql`, import.meta.url), "utf8"));
	}
	db.exec(`INSERT INTO users(id,email,username,password,balance_micros,created_at,updated_at) VALUES
		('owner','owner','owner','',2000000,'',''), ('other','other','other','',2000000,'','');
		INSERT INTO models(id,name,display_name,capabilities,channel_id,input_price_per_m_tokens,output_price_per_m_tokens,created_at,updated_at) VALUES
		('a','lead','lead','{"chat":true}','provider',2000000,4000000,'',''),
		('b','small','small','{"chat":true}','provider',1000000,1000000,'','');
		INSERT INTO agent_teams(id,user_id,name,roles,created_at,updated_at) VALUES
		('team','owner','team','[{"name":"审校","model":"lead"},{"name":"实现"}]','','');`);
	for (const routes of [agentRoutes, automationsRoutes]) {
		routes.onError((err, c) => c.json({ message: err.message }, ("status" in err ? err.status : 500) as 400));
	}
});
afterAll(() => db.close());
beforeEach(() => {
	upstream.mockReset();
	db.exec(`DELETE FROM agent_runs; DELETE FROM automations; DELETE FROM notes; DELETE FROM budget_limits;
		UPDATE users SET status='active',balance_micros=2000000;`);
});

describe("Agent execution with the actual budget ledger", () => {
	it("routes a DAG in dependency order, bills each model, and serves only owned artifacts", async () => {
		upstream.mockResolvedValueOnce(completion("实现内容")).mockResolvedValueOnce(completion("审查内容")).mockResolvedValueOnce(completion("汇总内容"));
		const res = await request(runPath, { ...basicRun, plan });
		expect(res.status).toBe(200);
		const { run } = await res.json() as { run: { id: string; plan: string; cost_micros: number } };
		expect(upstream.mock.calls.map((args) => args[1])).toEqual(["small", "lead", "lead"]);
		expect(JSON.stringify(upstream.mock.calls[1][2].body)).toContain("实现内容");
		expect(run.cost_micros).toBe(33);
		expect(JSON.parse(run.plan)).toMatchObject([{ id: "review", worker_model: "lead", depends_on: ["build"] }, { id: "build", worker_model: "small" }]);
		const path = `/runs/${run.id}`;
		const { usage } = await (await request(`${path}/usage`)).json() as { usage: { id: string; cost_micros: number }[] };
		expect(usage.map((entry) => entry.cost_micros).sort((a, b) => a - b)).toEqual([5, 14, 14]);
		expect(new Set(usage.map((entry) => entry.id)).size).toBe(3);
		expect(db.prepare("SELECT count(*) AS n FROM budget_usage WHERE expires_ms IS NOT NULL").get()).toMatchObject({ n: 0 });
		const artifacts = `${path}/artifacts`;
		expect(await (await request(artifacts)).json()).toMatchObject({ artifacts: [{ id: "review" }, { id: "build" }, { id: "summary" }] });
		expect(await (await request(`${artifacts}/summary`)).text()).toBe("汇总内容");
		for (const part of [artifacts, `${artifacts}/build`, `${path}/usage`]) {
			expect((await request(part, undefined, { "x-user": "other" })).status).toBe(403);
		}
	});

	it("does not turn a rejected preview budget into a free fallback plan", async () => {
		db.exec("UPDATE users SET balance_micros=1 WHERE id='owner'");
		const res = await request("/teams/team/plan", { model: "lead", goal: "交付" });
		expect(res.status).toBe(402);
		expect(upstream).not.toHaveBeenCalled();
		expect(db.prepare("SELECT count(*) AS n FROM budget_usage WHERE expires_ms IS NOT NULL").get()).toMatchObject({ n: 0 });
	});

	it("rejects invalid plans before creating a run or calling any provider", async () => {
		for (const bad of [
			[plan[0]], [plan[1], plan[1]], [plan[0], { ...plan[1], depends_on: ["review"] }],
			[{ ...plan[1], role: "不存在" }], [{ ...plan[1], id: "summary" }],
		]) expect((await request(runPath, { ...basicRun, plan: bad })).status).toBe(400);
		expect(upstream).not.toHaveBeenCalled();
		expect(db.prepare("SELECT count(*) AS n FROM agent_runs").get()).toMatchObject({ n: 0 });
	});
});

describe("Cron slot claims", () => {
	it("runs the latest due slot once, even with concurrent maintenance ticks", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(now);
			db.exec(`INSERT INTO automations(id,user_id,name,prompt,schedule_cron,created_at,updated_at) VALUES
				('a','owner','due','生成笔记','0 9 * * *','2026-04-03T08:00:00.000Z','2026-04-03T08:00:00.000Z'),
				('b','other','later','稍后','0 13 * * *','2026-04-03T08:00:00.000Z','2026-04-03T08:00:00.000Z');`);
			upstream.mockImplementation(async () => completion("完成"));
			const counts = await Promise.all([runRoutines(env), runRoutines(env)]);
			expect(counts.sort()).toEqual([0, 1]);
			expect(await runRoutines(env)).toBe(0);
			expect(db.prepare("SELECT id, last_run_at FROM automations ORDER BY id").all()).toEqual([
				{ id: "a", last_run_at: "2026-04-03T09:00:00.000Z" },
				{ id: "b", last_run_at: null },
			]);
			expect(db.prepare("SELECT request_id, expires_ms FROM budget_usage WHERE request_id LIKE 'automation:%'").all())
				.toEqual([{ request_id: "automation:a:2026-04-03T09:00:00.000Z", expires_ms: null }]);
			expect(upstream).toHaveBeenCalledTimes(1);
			expect(db.prepare("SELECT user_id,content FROM notes").all()).toMatchObject([{ user_id: "owner", content: "完成" }]);
		} finally { vi.useRealTimers(); }
	});
});
