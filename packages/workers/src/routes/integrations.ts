import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { HonoApp } from "../types/hono";
import { repo, requireAdmin, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import {
	INTEGRATION_ACTIONS,
	createApproval,
	executeApprovedWrite,
	listApprovals,
	listAudit,
	listPolicies,
	readIntegration,
	reviewApproval,
	savePolicy,
	type IntegrationAction,
	type IntegrationProvider,
} from "../services/integrations";

export const integrationsRoutes = new Hono<HonoApp>();
integrationsRoutes.use("*", requireAuth);
integrationsRoutes.use("*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	if (c.get("apiKeyId")) throw forbidden("集成仅允许账号会话");
	await next();
});

const providerSchema = z.enum(["github", "cloudflare"]);
const policyInput = z.object({
	provider: providerSchema,
	resource: z.string().min(1).max(256),
	actions: z.array(z.string()).min(1).max(8),
	user_ids: z.array(z.string().min(1).max(128)).min(1).max(500),
	enabled: z.boolean().default(true),
}).strict();

integrationsRoutes.get("/policies", requireAdmin, async (c) => {
	const policies = await listPolicies(c.env);
	return c.json({ policies: policies.map((policy) => ({
		id: policy.id,
		provider: policy.provider,
		resource: policy.resource,
		actions: safeJsonArray(policy.actions),
		user_ids: safeJsonArray(policy.user_ids),
		enabled: policy.enabled === 1,
		created_by: policy.created_by,
		updated_by: policy.updated_by,
		created_at: policy.created_at,
		updated_at: policy.updated_at,
	})) });
});

integrationsRoutes.put("/policies", requireAdmin, async (c) => {
	const admin = c.get("user");
	if (!admin) throw unauthorized();
	const parsed = policyInput.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) throw badRequest("集成策略格式无效");
	const validActions = INTEGRATION_ACTIONS[parsed.data.provider] as readonly string[];
	if (parsed.data.actions.some((action) => !validActions.includes(action))) throw badRequest("actions 包含 provider 不支持的动作");
	const r = repo(c.env);
	for (const id of parsed.data.user_ids) if (!(await r.users.findById(id))) throw notFound(`用户不存在：${id}`);
	const policy = await savePolicy(c.env, admin.id, {
		provider: parsed.data.provider as IntegrationProvider,
		resource: parsed.data.resource,
		actions: parsed.data.actions as IntegrationAction[],
		userIds: parsed.data.user_ids,
		enabled: parsed.data.enabled,
	});
	return c.json({ policy: {
		...policy,
		actions: safeJsonArray(policy.actions),
		user_ids: safeJsonArray(policy.user_ids),
		enabled: policy.enabled === 1,
	} });
});

integrationsRoutes.get("/approvals", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ approvals: await listApprovals(c.env, user.id, user.role === "admin") });
});

integrationsRoutes.post("/approvals", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body.provider !== "string" || !["github", "cloudflare"].includes(body.provider) || typeof body.resource !== "string" || typeof body.action !== "string" || typeof body.target !== "string") throw badRequest("provider、resource、action 和 target 必填");
	const approval = await createApproval(c.env, c.get("requestId"), user.id, {
		provider: body.provider as IntegrationProvider,
		resource: body.resource,
		action: body.action as IntegrationAction,
		target: body.target,
		parameters: body.parameters,
		mode: body.mode,
	});
	return c.json({ approval }, 201);
});

integrationsRoutes.post("/approvals/:id/review", requireAdmin, bodyLimit({ maxSize: 4096 }), async (c) => {
	const admin = c.get("user");
	if (!admin) throw unauthorized();
	const body = await c.req.json().catch(() => null) as { decision?: unknown } | null;
	if (!body || (body.decision !== "approved" && body.decision !== "rejected")) throw badRequest("decision 必须为 approved 或 rejected");
	const approval = await reviewApproval(c.env, c.get("requestId"), admin.id, c.req.param("id"), body.decision);
	return c.json({ approval });
});

integrationsRoutes.post("/approvals/:id/execute", bodyLimit({ maxSize: 4096 }), async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = await c.req.json().catch(() => null) as { mode?: unknown } | null;
	const result = await executeApprovedWrite(c.env, c.get("requestId"), user.id, c.req.param("id"), body?.mode);
	return c.json({ status: result.status, data: result.data });
});

integrationsRoutes.get("/audit", requireAdmin, async (c) => {
	const limit = Number(c.req.query("limit") ?? 100);
	if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest("limit 必须为 1-200 的整数");
	return c.json({ audit: await listAudit(c.env, limit) });
});

integrationsRoutes.get("/github/repos/:owner/:repo", async (c) => {
	const resource = `${c.req.param("owner")}/${c.req.param("repo")}`;
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "github", resource, "github:repo.read") });
});

integrationsRoutes.get("/github/repos/:owner/:repo/issues", async (c) => {
	const resource = `${c.req.param("owner")}/${c.req.param("repo")}`;
	const state = c.req.query("state") ?? "open";
	if (state !== "open" && state !== "closed" && state !== "all") throw badRequest("state 必须为 open、closed 或 all");
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "github", resource, "github:issues.read", state) });
});

integrationsRoutes.get("/github/repos/:owner/:repo/pulls", async (c) => {
	const resource = `${c.req.param("owner")}/${c.req.param("repo")}`;
	const state = c.req.query("state") ?? "open";
	if (state !== "open" && state !== "closed" && state !== "all") throw badRequest("state 必须为 open、closed 或 all");
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "github", resource, "github:pulls.read", state) });
});

integrationsRoutes.get("/github/repos/:owner/:repo/ci", async (c) => {
	const resource = `${c.req.param("owner")}/${c.req.param("repo")}`;
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "github", resource, "github:ci.read") });
});

integrationsRoutes.get("/cloudflare/accounts/:account/projects", async (c) => {
	const resource = c.req.param("account");
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "cloudflare", resource, "cloudflare:projects.read") });
});

integrationsRoutes.get("/cloudflare/accounts/:account/projects/:project/deployments", async (c) => {
	const resource = `${c.req.param("account")}/${c.req.param("project")}`;
	return c.json({ data: await readIntegration(c.env, c.get("requestId"), c.get("user")!.id, "cloudflare", resource, "cloudflare:deployments.read") });
});

function safeJsonArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value) as unknown;
		return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
	} catch {
		return [];
	}
}
