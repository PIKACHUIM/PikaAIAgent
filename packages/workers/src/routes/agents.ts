/**
 * Agent 团队路由：/api/agents/*
 */

import { Hono } from "hono";
import { z } from "zod";
import {
	badRequest,
	forbidden,
	notFound,
	unauthorized,
} from "../lib/api-error";
import { repo, requireAuth } from "../middleware/auth";
import {
	MAX_ROLE_NAME,
	MAX_ROLE_PROMPT,
	MAX_RUN_TASKS,
	MAX_TASK_TEXT,
	MAX_TEAM_ROLES,
	type TeamRole,
	type PlannedTask,
	agentMeter,
	billAgentUsage,
	resolveAgentScope,
	runArtifacts,
	runUsage,
	planTasksWithUsage,
	validatePlan,
	runTeam,
	startTeamRun,
} from "../services/agents";
import { assertCanSpend } from "../services/billing";
import type { HonoApp } from "../types/hono";

export const agentRoutes = new Hono<HonoApp>();
agentRoutes.use("*", requireAuth);

const DEFAULT_ROLES: TeamRole[] = [
	{ name: "产品经理", prompt: "你负责明确需求、拆解目标与验收标准。" },
	{ name: "工程师", prompt: "你负责给出可落地的技术方案与实现细节。" },
	{ name: "评审", prompt: "你负责检查风险、遗漏与更简单的替代方案。" },
];

const roleSchema = z.object({
	name: z.string().trim().min(1).max(MAX_ROLE_NAME),
	prompt: z.string().trim().max(MAX_ROLE_PROMPT).optional(),
	model: z.string().trim().min(1).max(200).optional(),
	fallback_model: z.string().trim().min(1).max(200).optional(),
});
const rolesSchema = z
	.array(roleSchema)
	.min(1)
	.max(MAX_TEAM_ROLES)
	.refine(
		(roles) => new Set(roles.map((role) => role.name)).size === roles.length,
		"角色名称不能重复",
	);
const teamCreateSchema = z.object({
	name: z.string().trim().min(1).max(100),
	description: z.string().trim().max(1000).optional(),
	roles: rolesSchema.optional(),
});
const teamPatchSchema = z
	.object({
		name: z.string().trim().min(1).max(100).optional(),
		description: z.string().trim().max(1000).optional(),
		roles: rolesSchema.optional(),
	})
	.refine(
		(body) =>
			body.name !== undefined ||
			body.description !== undefined ||
			body.roles !== undefined,
		"至少需要修改一个字段",
	);
const plannedTaskSchema = z.object({
	id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
	role: z.string().trim().min(1).max(MAX_ROLE_NAME),
	task: z.string().trim().min(1).max(MAX_TASK_TEXT),
	depends_on: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(MAX_RUN_TASKS - 1).optional(),
});
const planRequestSchema = z.object({
	goal: z.string().trim().min(1).max(8000),
	model: z.string().trim().min(1).max(200),
});
const runRequestSchema = z.object({
	goal: z.string().trim().min(1).max(8000),
	model: z.string().trim().min(1).max(200),
	worker_model: z.string().trim().min(1).max(200).optional(),
	budget_micros: z.number().int().nonnegative().optional(),
	workspace_id: z.string().trim().min(1).max(200).optional(),
	session_id: z.string().trim().min(1).max(200).optional(),
	plan: z.array(plannedTaskSchema).min(1).max(MAX_RUN_TASKS).optional(),
	async: z.boolean().optional(),
});

async function parseBody<T>(
	request: { json: () => Promise<unknown> },
	schema: z.ZodType<T>,
): Promise<T> {
	const raw = await request.json().catch(() => null);
	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		throw badRequest(
			parsed.error.issues[0]?.message || "请求参数无效",
			parsed.error.issues.map((issue) => ({
				path: issue.path.join("."),
				message: issue.message,
			})),
		);
	}
	return parsed.data;
}

agentRoutes.get("/teams", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const teams = await repo(c.env).agentTeams.list(user.id);
	return c.json({ teams, default_roles: DEFAULT_ROLES });
});

agentRoutes.post("/teams", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = await parseBody(c.req, teamCreateSchema);
	const roles = body.roles ?? DEFAULT_ROLES;
	const team = await repo(c.env).agentTeams.create({
		user_id: user.id,
		name: body.name,
		description: body.description,
		roles: JSON.stringify(roles),
	});
	return c.json({ team });
});

agentRoutes.patch("/teams/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const team = await r.agentTeams.findById(c.req.param("id"));
	if (!team) throw notFound("团队不存在");
	if (team.user_id !== user.id) throw forbidden();
	const body = await parseBody(c.req, teamPatchSchema);
	const updated = await r.agentTeams.update(team.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.description !== undefined
			? { description: body.description }
			: {}),
		...(body.roles !== undefined ? { roles: JSON.stringify(body.roles) } : {}),
	});
	return c.json({ team: updated });
});

agentRoutes.delete("/teams/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const team = await r.agentTeams.findById(c.req.param("id"));
	if (!team) throw notFound("团队不存在");
	if (team.user_id !== user.id) throw forbidden();
	await r.agentTeams.delete(team.id);
	return c.json({ ok: true });
});

agentRoutes.post("/teams/:id/plan", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const team = await r.agentTeams.findById(c.req.param("id"));
	if (!team) throw notFound("团队不存在");
	if (team.user_id !== user.id) throw forbidden();
	const body = await parseBody(c.req, planRequestSchema);
	await assertCanSpend(c.env, user);
	const scope = await resolveAgentScope(c.env, user, { apiKeyId: c.get("apiKeyId"), sessionId: null });
	const meter = agentMeter(c.env, user, scope);
	const planned = await planTasksWithUsage(meter, body.model, team, body.goal);
	return c.json({ tasks: planned.tasks, fallback: planned.fallback, cost_micros: await billAgentUsage(c.env, user, body.model, planned.usage) });
});

agentRoutes.post("/teams/:id/run", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const team = await r.agentTeams.findById(c.req.param("id"));
	if (!team) throw notFound("团队不存在");
	if (team.user_id !== user.id) throw forbidden();
	const body = await parseBody(c.req, runRequestSchema);
	await assertCanSpend(c.env, user);
	const scope = await resolveAgentScope(c.env, user, {
		apiKeyId: c.get("apiKeyId"), workspaceId: body.workspace_id ?? null, sessionId: body.session_id ?? null,
		budgetMicros: body.budget_micros,
	});
	const params = {
		team, goal: body.goal, model: body.model, workerModel: body.worker_model,
		...scope, plan: body.plan as PlannedTask[] | undefined,
	};

	if (body.async) {
		const { run, done } = await startTeamRun(c.env, user, params);
		const settled = done.catch((err) => {
			console.error("[Agent] 后台运行失败", run.id, err);
			return null;
		});
		let scheduled = false;
		try {
			c.executionCtx.waitUntil(settled);
			scheduled = true;
		} catch {
			/* 非 Worker 请求上下文（本地测试/自托管）没有 waitUntil */
		}
		if (!scheduled) void settled;
		return c.json({ run }, 202);
	}

	const run = await runTeam(c.env, user, params);
	return c.json({ run });
});

agentRoutes.get("/runs", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const runs = await repo(c.env).agentRuns.listByUser(user.id);
	return c.json({ runs });
});

agentRoutes.get("/runs/:id/usage", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const run = await repo(c.env).agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id && user.role !== "admin") throw forbidden();
	return c.json({ usage: await runUsage(c.env, run) });
});

agentRoutes.get("/runs/:id/artifacts", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const run = await repo(c.env).agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id && user.role !== "admin") throw forbidden();
	return c.json({ artifacts: runArtifacts(run).map(({ content: _content, ...artifact }) => artifact) });
});

agentRoutes.get("/runs/:id/artifacts/:artifactId", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const run = await repo(c.env).agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id && user.role !== "admin") throw forbidden();
	const artifact = runArtifacts(run).find(({ id }) => id === c.req.param("artifactId"));
	if (!artifact) throw notFound("产物不存在");
	return new Response(artifact.content, { headers: { "content-type": artifact.media_type, "content-disposition": `inline; filename="${artifact.name}"` } });
});

agentRoutes.get("/runs/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const run = await repo(c.env).agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id && user.role !== "admin") throw forbidden();
	return c.json({ run });
});

agentRoutes.post("/runs/:id/cancel", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const run = await r.agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id) throw forbidden();
	if (run.status === "canceled") return c.json({ run });
	if (run.status !== "running") throw badRequest("运行已结束，无法取消");
	const canceled = await r.agentRuns.cancel(run.id, user.id);
	if (!canceled) {
		const latest = await r.agentRuns.findById(run.id);
		if (latest && latest.status !== "running") return c.json({ run: latest });
		throw badRequest("运行已结束，无法取消");
	}
	return c.json({ run: canceled });
});
