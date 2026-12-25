import { sql } from "kysely";
import type { AppEnv } from "../env";
import { getDb } from "../db";
import { ApiError, badRequest, conflict, forbidden, notFound } from "../lib/api-error";
import { sha256Hex } from "../lib/crypto";

export type IntegrationProvider = "github" | "cloudflare";
export type IntegrationAction =
	| "github:repo.read"
	| "github:issues.read"
	| "github:issues.create"
	| "github:pulls.read"
	| "github:pulls.create"
	| "github:ci.read"
	| "cloudflare:projects.read"
	| "cloudflare:deployments.read"
	| "cloudflare:deployments.retry"
	| "cloudflare:deployments.rollback";

export interface IntegrationPolicy {
	id: string;
	provider: IntegrationProvider;
	resource: string;
	actions: string;
	user_ids: string;
	enabled: number;
	created_by: string;
	updated_by: string;
	created_at: string;
	updated_at: string;
}

export interface IntegrationApproval {
	id: string;
	actor_user_id: string;
	provider: IntegrationProvider;
	resource: string;
	action: IntegrationAction;
	target: string;
	parameters_hash: string;
	parameters_json: string;
	state: "pending" | "approved" | "rejected" | "consumed" | "expired";
	approved_by: string | null;
	created_at: string;
	expires_at: string;
	consumed_at: string | null;
}

export interface IntegrationAudit {
	id: string;
	request_id: string;
	actor_user_id: string;
	approved_by: string | null;
	provider: string;
	resource: string;
	action: string;
	target: string;
	outcome: string;
	upstream_status: number | null;
	created_at: string;
}

export const INTEGRATION_ACTIONS: Record<IntegrationProvider, readonly IntegrationAction[]> = {
	github: [
		"github:repo.read",
		"github:issues.read",
		"github:issues.create",
		"github:pulls.read",
		"github:pulls.create",
		"github:ci.read",
	],
	cloudflare: ["cloudflare:projects.read", "cloudflare:deployments.read", "cloudflare:deployments.retry", "cloudflare:deployments.rollback"],
};

const NOW = () => new Date().toISOString();
const UUID = () => crypto.randomUUID();
const MAX_APPROVAL_MS = 10 * 60_000;

export function isValidResource(provider: IntegrationProvider, resource: string, action?: IntegrationAction): boolean {
	if (provider === "github") {
		return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(resource) && !resource.endsWith("/.") && !resource.endsWith("/..");
	}
	if (action === "cloudflare:projects.read") return /^[a-f0-9]{32}$/i.test(resource);
	if (action === "cloudflare:deployments.read" || action === "cloudflare:deployments.retry" || action === "cloudflare:deployments.rollback") return /^[a-f0-9]{32}\/[a-z0-9-]{1,58}$/i.test(resource);
	return /^[a-f0-9]{32}(?:\/[a-z0-9-]{1,58})?$/i.test(resource);
}

export function isActionForProvider(provider: IntegrationProvider, action: string): action is IntegrationAction {
	return INTEGRATION_ACTIONS[provider].includes(action as IntegrationAction);
}

export function policyAllows(
	policy: Pick<IntegrationPolicy, "provider" | "resource" | "actions" | "user_ids" | "enabled"> | null | undefined,
	actorId: string,
	provider: IntegrationProvider,
	resource: string,
	action: IntegrationAction,
): boolean {
	if (!policy || policy.enabled !== 1 || policy.provider !== provider || policy.resource !== resource) return false;
	try {
		const actions = JSON.parse(policy.actions) as unknown;
		const users = JSON.parse(policy.user_ids) as unknown;
		return Array.isArray(actions) && actions.includes(action) && Array.isArray(users) && users.includes(actorId);
	} catch {
		return false;
	}
}

function assertExecuteMode(mode: unknown) {
	if (mode === "plan" || mode === "Plan") throw new ApiError(403, "plan_write_forbidden", "Plan 模式禁止执行集成写操作");
	if (typeof mode !== "string" || !["always_ask", "accept_edits", "auto", "dont_ask"].includes(mode)) throw forbidden("该权限模式不可用于集成写操作");
}

export function normalizeWrite(
	provider: IntegrationProvider,
	resource: string,
	action: IntegrationAction,
	target: string,
	parameters: unknown,
): { target: string; parameters: Record<string, unknown> } {
	if (!isActionForProvider(provider, action) || (!action.endsWith(".create") && action !== "cloudflare:deployments.retry" && action !== "cloudflare:deployments.rollback")) throw forbidden("该集成动作不允许写入");
	if (!isValidResource(provider, resource, action)) throw badRequest("resource 格式无效");
	if (provider === "cloudflare") {
		if (action !== "cloudflare:deployments.retry" && action !== "cloudflare:deployments.rollback") throw forbidden("当前 Cloudflare 动作不允许写入");
		if (!/^([a-f0-9]{32})\/([a-z0-9-]{1,58})\/([A-Za-z0-9_-]{1,128})$/.test(target) || !target.startsWith(`${resource}/`)) throw badRequest("target 必须是项目白名单内的部署 ID");
		if (!parameters || typeof parameters !== "object" || Array.isArray(parameters) || Object.keys(parameters).length !== 0) throw badRequest("Cloudflare 部署操作不接受参数");
		return { target, parameters: {} };
	}
	const expectedTarget = action === "github:issues.create" ? `${resource}/issues` : `${resource}/pulls`;
	if (target !== expectedTarget) throw badRequest("target 必须是资源的规范写入目标");
	if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) throw badRequest("parameters 必须是对象");
	const input = parameters as Record<string, unknown>;
	const allowedKeys = action === "github:issues.create" ? ["title", "body", "labels"] : ["title", "body", "head", "base", "draft"];
	if (Object.keys(input).some((key) => !allowedKeys.includes(key))) throw badRequest("parameters 包含不支持的字段");
	if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 256) throw badRequest("title 必须为 1-256 字符");
	const result: Record<string, unknown> = { title: input.title.trim() };
	if (input.body !== undefined) {
		if (typeof input.body !== "string" || input.body.length > 10_000) throw badRequest("body 最长 10000 字符");
		result.body = input.body;
	}
	if (action === "github:issues.create" && input.labels !== undefined) {
		if (!Array.isArray(input.labels) || input.labels.length > 20 || input.labels.some((v) => typeof v !== "string" || v.length < 1 || v.length > 50)) throw badRequest("labels 必须是最多 20 个字符串");
		result.labels = input.labels;
	}
	if (action === "github:pulls.create") {
		for (const name of ["head", "base"] as const) {
			if (typeof input[name] !== "string" || !input[name] || input[name]!.length > 255) throw badRequest(`${name} 必须为 1-255 字符`);
			result[name] = (input[name] as string).trim();
		}
		if (input.draft !== undefined) {
			if (typeof input.draft !== "boolean") throw badRequest("draft 必须是布尔值");
			result.draft = input.draft;
		}
	}
	return { target: expectedTarget, parameters: result };
}

async function audit(
	env: AppEnv,
	data: Omit<IntegrationAudit, "id" | "created_at">,
): Promise<void> {
	const db = getDb(env);
	await sql`INSERT INTO integration_audit
		(id, request_id, actor_user_id, approved_by, provider, resource, action, target, outcome, upstream_status, created_at)
		VALUES (${UUID()}, ${data.request_id}, ${data.actor_user_id}, ${data.approved_by}, ${data.provider}, ${data.resource}, ${data.action}, ${data.target}, ${data.outcome}, ${data.upstream_status}, ${NOW()})`.execute(db);
}

export async function listPolicies(env: AppEnv): Promise<IntegrationPolicy[]> {
	return (await sql<IntegrationPolicy>`SELECT * FROM integration_policies ORDER BY provider, resource`.execute(getDb(env))).rows;
}

export async function savePolicy(
	env: AppEnv,
	adminId: string,
	input: { provider: IntegrationProvider; resource: string; actions: IntegrationAction[]; userIds: string[]; enabled: boolean },
): Promise<IntegrationPolicy> {
	if (!isValidResource(input.provider, input.resource)) throw badRequest("resource 格式无效");
	if (input.actions.length === 0 || input.actions.some((action) => !isActionForProvider(input.provider, action))) throw badRequest("actions 必须是该 provider 的非空白名单");
	for (const action of input.actions) {
		if (!isValidResource(input.provider, input.resource, action)) throw badRequest(`resource 与 ${action} 不匹配`);
	}
	if (input.userIds.length === 0 || input.userIds.length > 500 || input.userIds.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw badRequest("user_ids 必须是 1-500 个有效用户 ID");
	const now = NOW();
	const id = `integration:${input.provider}:${input.resource}`;
	const rows = (await sql<IntegrationPolicy>`INSERT INTO integration_policies
		(id, provider, resource, actions, user_ids, enabled, created_by, updated_by, created_at, updated_at)
		VALUES (${id}, ${input.provider}, ${input.resource}, ${JSON.stringify([...new Set(input.actions)])}, ${JSON.stringify([...new Set(input.userIds)])}, ${input.enabled ? 1 : 0}, ${adminId}, ${adminId}, ${now}, ${now})
		ON CONFLICT(provider, resource) DO UPDATE SET actions=excluded.actions, user_ids=excluded.user_ids, enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at
		RETURNING *`.execute(getDb(env))).rows;
	if (!rows[0]) throw new ApiError(500, "integration_policy_write_failed", "保存集成策略失败");
	return rows[0];
}

export async function listApprovals(env: AppEnv, userId: string, isAdmin: boolean): Promise<IntegrationApproval[]> {
	const result = isAdmin
		? await sql<IntegrationApproval>`SELECT * FROM integration_approvals ORDER BY created_at DESC LIMIT 100`.execute(getDb(env))
		: await sql<IntegrationApproval>`SELECT * FROM integration_approvals WHERE actor_user_id=${userId} ORDER BY created_at DESC LIMIT 100`.execute(getDb(env));
	return result.rows;
}

export async function listAudit(env: AppEnv, limit = 100): Promise<IntegrationAudit[]> {
	const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 200);
	return (await sql<IntegrationAudit>`SELECT * FROM integration_audit ORDER BY created_at DESC LIMIT ${safeLimit}`.execute(getDb(env))).rows;
}

async function loadPolicy(env: AppEnv, provider: IntegrationProvider, resource: string): Promise<IntegrationPolicy | null> {
	return (await sql<IntegrationPolicy>`SELECT * FROM integration_policies WHERE provider=${provider} AND resource=${resource} AND enabled=1`.execute(getDb(env))).rows[0] ?? null;
}

async function requireAllowed(
	env: AppEnv,
	requestId: string,
	actorId: string,
	provider: IntegrationProvider,
	resource: string,
	action: IntegrationAction,
	target: string,
): Promise<IntegrationPolicy> {
	const policy = await loadPolicy(env, provider, resource);
	if (!policyAllows(policy, actorId, provider, resource, action)) {
		await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: null, provider, resource, action, target, outcome: "denied_policy", upstream_status: null });
		throw forbidden("组织集成策略未授权此用户、资源或动作");
	}
	return policy!;
}

export async function authorizeRead(
	env: AppEnv,
	requestId: string,
	actorId: string,
	provider: IntegrationProvider,
	resource: string,
	action: IntegrationAction,
	target: string,
): Promise<void> {
	if (!isActionForProvider(provider, action) || action.endsWith(".create") || action.endsWith(".retry") || action.endsWith(".rollback") || !isValidResource(provider, resource, action)) throw forbidden("集成读取动作无效");
	await requireAllowed(env, requestId, actorId, provider, resource, action, target);
}

export async function createApproval(
	env: AppEnv,
	requestId: string,
	actorId: string,
	input: { provider: IntegrationProvider; resource: string; action: IntegrationAction; target: string; parameters: unknown; mode: unknown },
): Promise<IntegrationApproval> {
	assertExecuteMode(input.mode);
	const normalized = normalizeWrite(input.provider, input.resource, input.action, input.target, input.parameters);
	await requireAllowed(env, requestId, actorId, input.provider, input.resource, input.action, normalized.target);
	const parametersJson = JSON.stringify(normalized.parameters);
	const now = NOW();
	const expiresAt = new Date(Date.now() + MAX_APPROVAL_MS).toISOString();
	const row = (await sql<IntegrationApproval>`INSERT INTO integration_approvals
		(id, actor_user_id, provider, resource, action, target, parameters_hash, parameters_json, state, approved_by, created_at, expires_at, consumed_at)
		VALUES (${UUID()}, ${actorId}, ${input.provider}, ${input.resource}, ${input.action}, ${normalized.target}, ${await sha256Hex(parametersJson)}, ${parametersJson}, 'pending', NULL, ${now}, ${expiresAt}, NULL)
		RETURNING *`.execute(getDb(env))).rows[0];
	if (!row) throw new ApiError(500, "integration_approval_write_failed", "创建安全审批失败");
	await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: null, provider: input.provider, resource: input.resource, action: input.action, target: normalized.target, outcome: "approval_requested", upstream_status: null });
	return row;
}

export async function reviewApproval(
	env: AppEnv,
	requestId: string,
	approverId: string,
	approvalId: string,
	decision: "approved" | "rejected",
): Promise<IntegrationApproval> {
	const db = getDb(env);
	const current = (await sql<IntegrationApproval>`SELECT * FROM integration_approvals WHERE id=${approvalId}`.execute(db)).rows[0];
	if (!current) throw notFound("安全审批不存在");
	if (current.actor_user_id === approverId) throw forbidden("审批人不能是操作发起人");
	const now = NOW();
	const row = (await sql<IntegrationApproval>`UPDATE integration_approvals SET state=${decision}, approved_by=${approverId}
		WHERE id=${approvalId} AND state='pending' AND expires_at>${now} RETURNING *`.execute(db)).rows[0];
	if (!row) throw conflict("审批已处理或已过期");
	await audit(env, { request_id: requestId, actor_user_id: current.actor_user_id, approved_by: approverId, provider: current.provider, resource: current.resource, action: current.action, target: current.target, outcome: `approval_${decision}`, upstream_status: null });
	return row;
}

function githubTarget(action: IntegrationAction): string | null {
	if (action === "github:issues.create") return "issues";
	if (action === "github:pulls.create") return "pulls";
	return null;
}

function cloudflareDeploymentPath(approval: IntegrationApproval): string | null {
	if (approval.provider !== "cloudflare" || !approval.target.startsWith(`${approval.resource}/`)) return null;
	const [, project, deployment] = approval.target.split("/");
	const operation = approval.action === "cloudflare:deployments.retry" ? "retry" : approval.action === "cloudflare:deployments.rollback" ? "rollback" : null;
	if (!operation || !project || !deployment) return null;
	const [account] = approval.resource.split("/");
	return `/accounts/${safePathSegment(account)}/pages/projects/${safePathSegment(project)}/deployments/${safePathSegment(deployment)}/${operation}`;
}

async function upstreamRequest(
	env: AppEnv,
	provider: IntegrationProvider,
	path: string,
	method: "GET" | "POST",
	body?: Record<string, unknown>,
): Promise<{ status: number; data: unknown }> {
	const token = provider === "github" ? env.GITHUB_TOKEN : env.CLOUDFLARE_API_TOKEN;
	if (!token) throw new ApiError(503, "integration_not_configured", `${provider} 集成凭证未配置`);
	const base = provider === "github" ? "https://api.github.com" : "https://api.cloudflare.com/client/v4";
	const response = await fetch(`${base}${path}`, {
		method,
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
		headers: provider === "github"
			? { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", ...(body ? { "content-type": "application/json" } : {}) }
			: { accept: "application/json", authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const data = await response.json().catch(() => null);
	return { status: response.status, data };
}

function parseResponse(response: { status: number; data: unknown }, provider: IntegrationProvider): unknown {
	if (response.status < 200 || response.status >= 300) {
		throw new ApiError(502, "integration_upstream_error", `${provider} API 请求失败（HTTP ${response.status}）`);
	}
	const data = response.data as Record<string, unknown> | null;
	if (!data || typeof data !== "object") return null;
	if (provider === "github") return data;
	return data.result ?? data;
}

function safePathSegment(value: string): string {
	return encodeURIComponent(value);
}

export async function executeApprovedWrite(
	env: AppEnv,
	requestId: string,
	actorId: string,
	approvalId: string,
	mode: unknown,
): Promise<{ status: number; data: unknown }> {
	assertExecuteMode(mode);
	const db = getDb(env);
	const approval = (await sql<IntegrationApproval>`SELECT * FROM integration_approvals WHERE id=${approvalId}`.execute(db)).rows[0];
	if (!approval) throw notFound("安全审批不存在");
	if (approval.actor_user_id !== actorId) throw forbidden("安全审批仅允许发起人使用");
	if (approval.state !== "approved" || approval.expires_at <= NOW()) throw conflict("安全审批未批准、已使用或已过期");
	const action = approval.action;
	if (!isActionForProvider(approval.provider, action)) throw forbidden("审批动作无效");
	const parameters = JSON.parse(approval.parameters_json) as Record<string, unknown>;
	const normalized = normalizeWrite(approval.provider, approval.resource, action, approval.target, parameters);
	if (normalized.target !== approval.target || await sha256Hex(JSON.stringify(normalized.parameters)) !== approval.parameters_hash) throw forbidden("审批参数与原始动作不一致");
	await requireAllowed(env, requestId, actorId, approval.provider, approval.resource, action, approval.target);
	const consumedAt = NOW();
	const consumed = (await sql<IntegrationApproval>`UPDATE integration_approvals SET state='consumed', consumed_at=${consumedAt}
		WHERE id=${approvalId} AND actor_user_id=${actorId} AND state='approved' AND expires_at>${consumedAt} RETURNING *`.execute(db)).rows[0];
	if (!consumed) throw conflict("安全审批已使用或已过期");
	try {
		let response: { status: number; data: unknown };
		if (approval.provider === "cloudflare") {
			const path = cloudflareDeploymentPath(approval);
			if (!path) throw forbidden("Cloudflare 部署操作无效");
			response = await upstreamRequest(env, "cloudflare", path, "POST", parameters);
		} else {
			const collection = githubTarget(action);
			if (!collection) throw forbidden("写入动作未实现");
			const [owner, repository] = approval.resource.split("/");
			const path = `/repos/${safePathSegment(owner)}/${safePathSegment(repository)}/${collection}`;
			response = await upstreamRequest(env, "github", path, "POST", parameters);
		}
		await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: consumed.approved_by, provider: approval.provider, resource: approval.resource, action, target: approval.target, outcome: response.status >= 200 && response.status < 300 ? "write_succeeded" : "write_upstream_rejected", upstream_status: response.status });
		if (response.status < 200 || response.status >= 300) throw new ApiError(502, "integration_upstream_error", `github API 请求失败（HTTP ${response.status}）`);
		if (approval.provider === "cloudflare") {
			const sanitized = sanitizeCloudflare("cloudflare:deployments.read", [response.data]);
			return { status: response.status, data: Array.isArray(sanitized) ? sanitized[0] ?? null : null };
		}
		return response;
	} catch (error) {
		if (error instanceof ApiError && error.code === "integration_upstream_error") throw error;
		await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: consumed.approved_by, provider: approval.provider, resource: approval.resource, action, target: approval.target, outcome: "write_failed", upstream_status: null });
		if (error instanceof ApiError) throw error;
		throw new ApiError(502, "integration_unavailable", "外部集成暂不可用");
	}
}

function githubRepoPath(resource: string): string {
	const [owner, repository] = resource.split("/");
	return `/repos/${safePathSegment(owner)}/${safePathSegment(repository)}`;
}

function sanitizeGithub(action: IntegrationAction, data: unknown): unknown {
	if (!Array.isArray(data)) return data;
	if (action === "github:issues.read") return data.map((row) => {
		const item = row as Record<string, unknown>;
		return { number: item.number, title: item.title, state: item.state, user: (item.user as Record<string, unknown> | undefined)?.login, labels: Array.isArray(item.labels) ? item.labels.map((label) => (label as Record<string, unknown>).name) : [], html_url: item.html_url, created_at: item.created_at, updated_at: item.updated_at };
	});
	if (action === "github:pulls.read") return data.map((row) => {
		const item = row as Record<string, unknown>;
		return { number: item.number, title: item.title, state: item.state, draft: item.draft, user: (item.user as Record<string, unknown> | undefined)?.login, head: (item.head as Record<string, unknown> | undefined)?.ref, base: (item.base as Record<string, unknown> | undefined)?.ref, html_url: item.html_url, created_at: item.created_at, updated_at: item.updated_at };
	});
	return data.map((row) => {
		const item = row as Record<string, unknown>;
		return { id: item.id, name: item.name, status: item.status, conclusion: item.conclusion, head_branch: item.head_branch, run_number: item.run_number, html_url: item.html_url, created_at: item.created_at, updated_at: item.updated_at };
	});
}

function sanitizeCloudflare(action: IntegrationAction, data: unknown): unknown {
	const rows = Array.isArray(data) ? data : action === "cloudflare:projects.read" && data && typeof data === "object" ? [data] : [];
	return rows.map((row) => {
		const item = row as Record<string, unknown>;
		if (action !== "cloudflare:projects.read") return { id: item.id, environment: item.environment, url: item.url, created_on: item.created_on, latest_stage: (item.latest_stage as Record<string, unknown> | undefined)?.status ?? (item.latest_stage as Record<string, unknown> | undefined)?.name };
		const deployment = item.latest_deployment && typeof item.latest_deployment === "object" ? item.latest_deployment as Record<string, unknown> : null;
		return {
			id: item.id,
			name: item.name,
			subdomain: item.subdomain,
			production_branch: item.production_branch,
			latest_deployment: action === "cloudflare:projects.read" && deployment ? { id: deployment.id, environment: deployment.environment, url: deployment.url, created_on: deployment.created_on, latest_stage: (deployment.latest_stage as Record<string, unknown> | undefined)?.status ?? (deployment.latest_stage as Record<string, unknown> | undefined)?.name } : null,
		};
	});
}

export async function readIntegration(
	env: AppEnv,
	requestId: string,
	actorId: string,
	provider: IntegrationProvider,
	resource: string,
	action: IntegrationAction,
	state: "open" | "closed" | "all" = "open",
): Promise<unknown> {
	if (!isActionForProvider(provider, action) || action.endsWith(".create") || action.endsWith(".retry") || action.endsWith(".rollback") || !isValidResource(provider, resource, action)) throw badRequest("集成读取参数无效");
	const collection = action === "github:issues.read" ? "issues" : action === "github:pulls.read" ? "pulls" : "actions/runs";
	const target = provider === "github" ? `${resource}/${collection}` : resource;
	await authorizeRead(env, requestId, actorId, provider, resource, action, target);
	try {
		let response: { status: number; data: unknown };
		if (provider === "github") {
			const path = action === "github:repo.read"
				? githubRepoPath(resource)
				: `${githubRepoPath(resource)}/${collection}${collection === "actions/runs" ? "?per_page=30" : `?state=${state}&per_page=30`}`;
			response = await upstreamRequest(env, provider, path, "GET");
		} else {
			const [account, project] = resource.split("/");
			const path = action === "cloudflare:projects.read"
				? `/accounts/${safePathSegment(account)}/pages/projects?per_page=30`
				: `/accounts/${safePathSegment(account)}/pages/projects/${safePathSegment(project)}/deployments?per_page=30`;
			response = await upstreamRequest(env, provider, path, "GET");
		}
		const parsed = parseResponse(response, provider);
		const sanitized = provider === "github"
			? sanitizeGithub(action, action === "github:repo.read" ? parsed : (parsed as Record<string, unknown>)?.workflow_runs ?? parsed)
			: action === "cloudflare:projects.read"
				? sanitizeCloudflare(action, parsed)
				: Array.isArray(parsed) ? parsed.map((row) => {
					const item = row as Record<string, unknown>;
					return { id: item.id, environment: item.environment, url: item.url, created_on: item.created_on, latest_stage: (item.latest_stage as Record<string, unknown> | undefined)?.status ?? (item.latest_stage as Record<string, unknown> | undefined)?.name };
				}) : [];
		await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: null, provider, resource, action, target, outcome: "read_succeeded", upstream_status: response.status });
		return sanitized;
	} catch (error) {
		await audit(env, { request_id: requestId, actor_user_id: actorId, approved_by: null, provider, resource, action, target, outcome: "read_failed", upstream_status: error instanceof ApiError ? Number(error.message.match(/HTTP (\d+)/)?.[1] ?? 0) || null : null });
		if (error instanceof ApiError) throw error;
		throw new ApiError(502, "integration_unavailable", "外部集成暂不可用");
	}
}
