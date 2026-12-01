/**
 * Agent 团队路由：/api/agents/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { planTasks, runTeam, type PlannedTask, type TeamRole } from "../services/agents";

export const agentRoutes = new Hono<HonoApp>();
agentRoutes.use("*", requireAuth);

const DEFAULT_ROLES: TeamRole[] = [
	{ name: "产品经理", prompt: "你负责明确需求、拆解目标与验收标准。" },
	{ name: "工程师", prompt: "你负责给出可落地的技术方案与实现细节。" },
	{ name: "评审", prompt: "你负责检查风险、遗漏与更简单的替代方案。" },
];

agentRoutes.get("/teams", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const teams = await repo(c.env).agentTeams.list(user.id);
	return c.json({ teams, default_roles: DEFAULT_ROLES });
});

agentRoutes.post("/teams", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		name?: string;
		description?: string;
		roles?: TeamRole[];
	};
	if (!body.name) throw badRequest("name 必填");
	const roles =
		Array.isArray(body.roles) && body.roles.length > 0 ? body.roles : DEFAULT_ROLES;
	const team = await repo(c.env).agentTeams.create({
		user_id: user.id,
		name: body.name,
		description: body.description,
		roles: JSON.stringify(roles.slice(0, 6)),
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
	const body = (await c.req.json()) as {
		name?: string;
		description?: string;
		roles?: TeamRole[];
	};
	const updated = await r.agentTeams.update(team.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.description !== undefined ? { description: body.description } : {}),
		...(body.roles ? { roles: JSON.stringify(body.roles.slice(0, 6)) } : {}),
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
	const body = (await c.req.json()) as { goal?: string; model?: string };
	if (!body.goal) throw badRequest("goal 必填");
	if (!body.model) throw badRequest("model 必填");
	const tasks = await planTasks(c.env, body.model, team, body.goal);
	return c.json({ tasks });
});

agentRoutes.post("/teams/:id/run", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const team = await r.agentTeams.findById(c.req.param("id"));
	if (!team) throw notFound("团队不存在");
	if (team.user_id !== user.id) throw forbidden();
	const body = (await c.req.json()) as {
		goal?: string;
		model?: string;
		plan?: PlannedTask[];
	};
	if (!body.goal) throw badRequest("goal 必填");
	if (!body.model) throw badRequest("model 必填");

	const run = await runTeam(c.env, user, {
		team,
		goal: body.goal,
		model: body.model,
		plan: body.plan,
	});
	return c.json({ run });
});

agentRoutes.get("/runs", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const runs = await repo(c.env).agentRuns.listByUser(user.id);
	return c.json({ runs });
});

agentRoutes.get("/runs/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const run = await repo(c.env).agentRuns.findById(c.req.param("id"));
	if (!run) throw notFound("运行记录不存在");
	if (run.user_id !== user.id && user.role !== "admin") throw forbidden();
	return c.json({ run });
});
