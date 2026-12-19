import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { getDb } from "../db";
import type { AppEnv } from "../env";
import {
	badRequest,
	forbidden,
	notFound,
	unauthorized,
} from "../lib/api-error";
import { sha256Hex } from "../lib/crypto";
import { requireAuth } from "../middleware/auth";
import type { HonoApp } from "../types/hono";

const kind = z.enum(["skill", "rule", "expert", "mcp"]);
const ref = z.object({ kind, id: z.string().min(1).max(128) }).strict();
const draft = z.object({ resources: z.array(ref).max(32) }).strict();
const roles = z
	.array(
		z.object({
			name: z.string().trim().min(1).max(80),
			prompt: z.string().trim().max(4000),
		}),
	)
	.max(6)
	.refine(
		(items) => new Set(items.map((item) => item.name)).size === items.length,
		"角色名称不能重复",
	);
type Ref = z.infer<typeof ref>;
type Version = {
	device_id: string;
	workspace_id: string;
	id: string;
	resources: string;
	created_at: string;
};
function database(env: AppEnv) {
	return getDb(env).$extendTables<{
		workspace_config_versions: Version;
		workspace_config_heads: {
			device_id: string;
			workspace_id: string;
			version_id: string;
		};
	}>();
}
const table = { skill: "skills", rule: "rules", mcp: "mcp_servers" } as const;
function visible(env: AppEnv, user: string, type: keyof typeof table) {
	return database(env)
		.selectFrom(table[type])
		.where("enabled", "=", 1)
		.where((eb) =>
			eb.or([eb("owner_id", "=", user), eb("owner_id", "is", null)]),
		);
}
async function snapshot(env: AppEnv, user: string, r: Ref) {
	const db = database(env);
	if (r.kind === "expert") {
		const team = await db
			.selectFrom("agent_teams")
			.select(["name", "roles"])
			.where("user_id", "=", user)
			.where("id", "=", r.id)
			.executeTakeFirst();
		if (team)
			return {
				...r,
				name: team.name,
				roles: roles.parse(JSON.parse(team.roles)),
			};
	} else if (r.kind === "mcp") {
		// Resolve MCP locally. Neither URLs nor headers are part of the portable snapshot.
		const row = await visible(env, user, r.kind)
			.select("name")
			.where("id", "=", r.id)
			.executeTakeFirst();
		if (row) return { ...r, name: row.name };
	} else {
		const row = await db
			.selectFrom(table[r.kind])
			.select(["name", "content"])
			.where("id", "=", r.id)
			.where("enabled", "=", 1)
			.where((eb) =>
				eb.or([eb("owner_id", "=", user), eb("owner_id", "is", null)]),
			)
			.executeTakeFirst();
		if (row) return { ...r, ...row };
	}
	throw notFound("所选资源不可用");
}

export const configRoutes = new Hono<HonoApp>();
const scope = "/devices/:deviceId/workspaces/:workspaceId/config";
configRoutes.get(`${scope}/current`, async (c) => {
	const token = c.req
		.header("authorization")
		?.match(/^Bearer (sahayi-node-[a-f0-9]{64})$/)?.[1];
	if (!token) throw unauthorized();
	const row = await database(c.env)
		.selectFrom("remote_devices as d")
		.innerJoin("users as u", "u.id", "d.user_id")
		.leftJoin("workspace_config_heads as h", (j) =>
			j
				.onRef("h.device_id", "=", "d.id")
				.on("h.workspace_id", "=", c.req.param("workspaceId")),
		)
		.leftJoin("workspace_config_versions as v", (j) =>
			j
				.onRef("v.device_id", "=", "h.device_id")
				.onRef("v.workspace_id", "=", "h.workspace_id")
				.onRef("v.id", "=", "h.version_id"),
		)
		.select(["v.id", "v.created_at", "v.resources"])
		.where("d.id", "=", c.req.param("deviceId"))
		.where("d.token_hash", "=", await sha256Hex(token))
		.where("d.revoked_at", "is", null)
		.where("u.status", "=", "active")
		.executeTakeFirst();
	if (!row) throw unauthorized();
	return c.json({
		version: row.id ? { ...row, resources: JSON.parse(row.resources!) } : null,
	});
});

configRoutes.use(`${scope}/*`, requireAuth, async (c, next) => {
	if (c.get("apiKeyId")) throw forbidden();
	const workspace = c.req.param("workspaceId");
	if (
		!workspace ||
		workspace.length > 256 ||
		/[\u0000-\u001f\u007f]/.test(workspace)
	)
		throw badRequest("工作区标识无效");
	const device = await database(c.env)
		.selectFrom("remote_devices")
		.select("id")
		.where("id", "=", c.req.param("deviceId")!)
		.where("user_id", "=", c.get("user")!.id)
		.where("revoked_at", "is", null)
		.executeTakeFirst();
	if (!device) throw notFound("设备不存在");
	await next();
});
configRoutes.get(`${scope}/catalog`, async (c) => {
	const user = c.get("user")!.id;
	const resources = await Promise.all(
		kind.options.map(async (k) => {
			const rows =
				k === "expert"
					? await database(c.env)
							.selectFrom("agent_teams")
							.select(["id", "name"])
							.where("user_id", "=", user)
							.execute()
					: await visible(c.env, user, k).select(["id", "name"]).execute();
			return rows.map((row) => ({ ...row, kind: k }));
		}),
	);
	return c.json({ resources: resources.flat() });
});
configRoutes.get(`${scope}/versions`, async (c) => {
	const versions = await database(c.env)
		.selectFrom("workspace_config_versions as v")
		.leftJoin("workspace_config_heads as h", (j) =>
			j
				.onRef("h.device_id", "=", "v.device_id")
				.onRef("h.workspace_id", "=", "v.workspace_id")
				.onRef("h.version_id", "=", "v.id"),
		)
		.select(["v.id", "v.created_at", "h.version_id as active_id"])
		.where("v.device_id", "=", c.req.param("deviceId"))
		.where("v.workspace_id", "=", c.req.param("workspaceId"))
		.orderBy("v.created_at", "desc")
		.orderBy("v.id")
		.execute();
	return c.json({
		versions: versions.map(({ active_id, ...v }) => ({
			...v,
			active: !!active_id,
		})),
	});
});
configRoutes.post(
	`${scope}/versions`,
	bodyLimit({ maxSize: 16384 }),
	async (c) => {
		const input = draft.safeParse(await c.req.json().catch(() => null));
		if (!input.success) throw badRequest("资源列表无效");
		const user = c.get("user")!.id;
		const resources = JSON.stringify(
			await Promise.all(
				input.data.resources.map((r) => snapshot(c.env, user, r)),
			),
		);
		if (new TextEncoder().encode(resources).length > 256 * 1024)
			throw badRequest("版本内容超过 256 KiB");
		const id = crypto.randomUUID();
		await database(c.env)
			.insertInto("workspace_config_versions")
			.values({
				device_id: c.req.param("deviceId"),
				workspace_id: c.req.param("workspaceId"),
				id,
				resources,
				created_at: new Date().toISOString(),
			})
			.execute();
		return c.json({ id }, 201);
	},
);
configRoutes.put(`${scope}/active/:versionId`, async (c) => {
	const row = await database(c.env)
		.insertInto("workspace_config_heads")
		.columns(["device_id", "workspace_id", "version_id"])
		.expression((eb) =>
			eb
				.selectFrom("workspace_config_versions")
				.select(["device_id", "workspace_id", "id as version_id"])
				.where("device_id", "=", c.req.param("deviceId"))
				.where("workspace_id", "=", c.req.param("workspaceId"))
				.where("id", "=", c.req.param("versionId")),
		)
		.onConflict((oc) =>
			oc
				.columns(["device_id", "workspace_id"])
				.doUpdateSet({ version_id: c.req.param("versionId") }),
		)
		.returning("version_id")
		.executeTakeFirst();
	if (!row) throw notFound("此工作区没有该版本");
	return c.json(row);
});
