import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Kysely, SqliteDialect } from "kysely";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { integrationsRoutes } from "./integrations";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/api-error";

let sqlite: DatabaseSync;
let db: Kysely<unknown>;
vi.mock("../db", () => ({ getDb: () => db }));
vi.mock("../middleware/auth", async (importActual) => ({
	...await importActual<typeof import("../middleware/auth")>(),
	requireAuth: async (c: any, next: () => Promise<void>) => {
		const id = c.req.header("actor");
		c.set("user", { id, role: id.startsWith("admin") ? "admin" : "user" });
		c.set("apiKeyId", c.req.header("key"));
		c.set("requestId", crypto.randomUUID());
		await next();
	},
	repo: () => ({ users: { findById: async (id: string) => id === "unknown" ? null : { id } } }),
}));
const env = { GITHUB_TOKEN: "test-only", CLOUDFLARE_API_TOKEN: "test-only" } as AppEnv;
const request = (path: string, actor = "u", body?: unknown, key = "") => integrationsRoutes.request(path, {
	method: body ? path === "/policies" ? "PUT" : "POST" : "GET",
	headers: { actor, key, "content-type": "application/json" },
	body: body === undefined ? undefined : JSON.stringify(body),
}, env);
const policy = { provider: "github", resource: "org/repo", actions: ["github:issues.read", "github:issues.create", "github:pulls.create", "github:pulls.read", "github:ci.read", "github:repo.read"], user_ids: ["u", "admin2"] };
const write = { provider: "github", resource: "org/repo", action: "github:issues.create", target: "org/repo/issues", parameters: { title: "original" }, mode: "always_ask" };
const mockFetch = vi.fn<typeof fetch>();
beforeEach(() => {
	sqlite = new DatabaseSync(":memory:");
	sqlite.exec(readFileSync(new URL("../../migrations/0018_integrations.sql", import.meta.url), "utf8"));
	// node:sqlite lacks better-sqlite3's reader flag, required by Kysely.
	db = new Kysely({ dialect: new SqliteDialect({ database: {
		prepare(query: string) {
			const stmt = sqlite.prepare(query);
			return { reader: /^\s*(SELECT|PRAGMA|WITH)\b/i.test(query) || /\bRETURNING\b/i.test(query), all: (args: any[]) => stmt.all(...args), run: (args: any[]) => stmt.run(...args) };
		}, close: () => sqlite.close(),
	} as never }) });
	integrationsRoutes.onError((e, c) => {
		// Vitest on Windows can load ApiError twice via differently cased drive letters.
		const apiError = e instanceof ApiError || (e.name === "ApiError" && "status" in e && "code" in e);
		if (!apiError) throw e;
		return c.json({ message: e.message }, (e as ApiError).status as 400);
	});
	vi.stubGlobal("fetch", mockFetch.mockReset());
});
afterEach(async () => { vi.unstubAllGlobals(); await db.destroy(); });
async function approved(input = write, actor = "u") {
	expect((await request("/policies", "admin", policy)).status).toBe(200);
	const response = await request("/approvals", actor, input);
	expect(response.status).toBe(201);
	const { approval } = await response.json() as any;
	const path = `/approvals/${approval.id}`;
	expect((await request(`${path}/review`, "admin", { decision: "approved" })).status).toBe(200);
	return `${path}/execute`;
}

describe("组织集成", () => {
	it("限制配置、账号、用户、资源和动作，拒绝任意基址", async () => {
		expect((await request("/policies", "u", policy)).status).toBe(403);
		expect((await request("/policies", "admin", policy, "api-key")).status).toBe(403);
		for (const patch of [{ base_url: "https://example.invalid" }, { actions: ["shell"] }, { resource: "org/." }, { user_ids: [] }]) {
			expect((await request("/policies", "admin", { ...policy, ...patch })).status).toBe(400);
		}
		expect((await request("/policies", "admin", { ...policy, actions: ["github:issues.read"] })).status).toBe(200);
		expect((await request("/github/repos/org/repo/issues", "admin")).status).toBe(403);
		expect((await request("/github/repos/org/other/issues")).status).toBe(403);
		expect((await request("/github/repos/org/repo/pulls")).status).toBe(403);
		expect((await request("/approvals", "u", write)).status).toBe(403);
		expect(mockFetch).not.toHaveBeenCalled();
	});
	it("GitHub 白名单摘要和固定路径，不返回上游内部字段", async () => {
		await request("/policies", "admin", policy);
		const item = { id: 1, number: 2, title: "item", status: "completed", private_field: "hidden" };
		for (const suffix of ["issues", "pulls", "ci"]) {
			mockFetch.mockResolvedValueOnce(Response.json(suffix === "ci" ? { workflow_runs: [item] } : [item]));
			const response = await request(`/github/repos/org/repo/${suffix}`);
			expect(response.status).toBe(200);
			expect(await response.text()).not.toContain("hidden");
		}
		expect(mockFetch).toHaveBeenCalledWith("https://api.github.com/repos/org/repo/actions/runs?per_page=30", expect.objectContaining({ redirect: "error", method: "GET" }));
	});
	it("Cloudflare Pages 项目与部署策略独立，不泄露环境变量", async () => {
		const account = "a".repeat(32);
		const base = `/cloudflare/accounts/${account}/projects`;
		const deployments = `${base}/site/deployments`;
		for (const project of [false, true]) {
			const path = project ? deployments : base;
			expect((await request(path)).status).toBe(403);
			await request("/policies", "admin", { provider: "cloudflare", resource: project ? `${account}/site` : account, user_ids: ["u"], actions: [project ? "cloudflare:deployments.read" : "cloudflare:projects.read"] });
			mockFetch.mockResolvedValueOnce(Response.json({ success: true, result: [{ id: "id", name: "site", latest_deployment: { id: "deploy", latest_stage: { status: "success" } }, env_vars: "hidden" }] }));
			const response = await request(path);
			expect(response.status).toBe(200);
			const text = await response.text();
			expect(text).not.toContain("hidden");
			if (project) expect(text).toContain("id");
		}
	});
	it("Cloudflare Pages 重试与回滚先审批、项目白名单绑定且一次消费", async () => {
		const account = "a".repeat(32);
		const resource = `${account}/site`;
		const policyInput = { provider: "cloudflare", resource, actions: ["cloudflare:deployments.retry", "cloudflare:deployments.rollback"], user_ids: ["u"] };
		expect((await request("/policies", "admin", policyInput)).status).toBe(200);
		for (const action of ["cloudflare:deployments.retry", "cloudflare:deployments.rollback"] as const) {
			const input = { provider: "cloudflare", resource, action, target: `${resource}/dep_1`, parameters: {}, mode: "always_ask" };
			const created = await request("/approvals", "u", input);
			expect(created.status).toBe(201);
			const { approval } = await created.json() as any;
			const path = `/approvals/${approval.id}`;
			expect((await request(`${path}/execute`, "u", { mode: input.mode })).status).toBe(409);
			expect((await request(`${path}/review`, "admin", { decision: "approved" })).status).toBe(200);
			mockFetch.mockResolvedValueOnce(Response.json({ success: true, result: { id: "dep_2", env_vars: "hidden" } }));
			const result = await request(`${path}/execute`, "u", { mode: input.mode });
			expect(result.status).toBe(200);
			expect(await result.text()).not.toContain("hidden");
			expect((await request(`${path}/execute`, "u", { mode: input.mode })).status).toBe(409);
			expect(mockFetch).toHaveBeenLastCalledWith(`https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/site/deployments/dep_1/${action.endsWith("retry") ? "retry" : "rollback"}`, expect.objectContaining({ method: "POST", redirect: "error", body: "{}" }));
		}
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});
	it("Plan 与绕过模式、错误目标、自审和未批准执行均拒绝", async () => {
		await request("/policies", "admin", policy);
		for (const mode of ["plan", "full_access", "bypass_permissions", undefined]) expect((await request("/approvals", "u", { ...write, mode })).status).toBe(403);
		expect((await request("/approvals", "u", { ...write, target: "org/other/issues" })).status).toBe(400);
		const { approval } = await (await request("/approvals", "admin2", write)).json() as any;
		expect((await request(`/approvals/${approval.id}/review`, "admin2", { decision: "approved" })).status).toBe(403);
		expect((await request(`/approvals/${approval.id}/execute`, "admin2", { mode: write.mode })).status).toBe(409);
		expect(mockFetch).not.toHaveBeenCalled();
	});
	it("审批绑定发起人及原始动作，仅并发消费一次且有审计", async () => {
		const path = await approved();
		expect((await request(path, "u", { mode: "plan" })).status).toBe(403);
		expect((await request(path, "admin2", { mode: write.mode })).status).toBe(403);
		mockFetch.mockResolvedValueOnce(Response.json({ number: 3 }, { status: 201 }));
		const responses = await Promise.all([1, 2].map(() => request(path, "u", { mode: write.mode })));
		expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockFetch).toHaveBeenCalledWith("https://api.github.com/repos/org/repo/issues", expect.objectContaining({ method: "POST", body: JSON.stringify(write.parameters) }));
		const audit = await (await request("/audit", "admin")).text();
		expect(audit).toContain("write_succeeded");
		expect(audit).not.toContain("original");
	});
	it("策略撤销与过期审批不产生外部请求", async () => {
		const path = await approved();
		await request("/policies", "admin", { ...policy, enabled: false });
		expect((await request(path, "u", { mode: write.mode })).status).toBe(403);
		sqlite.exec("UPDATE integration_approvals SET expires_at='2001-01-01'");
		expect((await request(path, "u", { mode: write.mode })).status).toBe(409);
		expect(mockFetch).not.toHaveBeenCalled();
	});
});
