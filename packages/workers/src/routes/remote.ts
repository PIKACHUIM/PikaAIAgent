import { Hono } from "hono";
import { configRoutes } from "./workspace-config";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { getDb } from "../db";
import type { RemoteDevice } from "../db/types";
import {
	ApiError,
	badRequest,
	forbidden,
	notFound,
	tooManyRequests,
} from "../lib/api-error";
import { randomHex, sha256Hex } from "../lib/crypto";
import { requireAuth } from "../middleware/auth";
import type { HonoApp } from "../types/hono";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const pairingTtlMs = 5 * 60 * 1000;
const deviceColumns = ["id", "name", "platform", "last_seen_at"] as const;
const redemption = z
	.object({
		code: z.string().regex(/^[A-Z0-9]{12}$/),
		name: z.string().trim().min(1).max(80),
		platform: z.enum(["windows", "macos", "linux", "android", "ios"]),
	})
	.strict();

function pairingCode() {
	return Array.from(
		crypto.getRandomValues(new Uint8Array(12)),
		(byte) => alphabet[byte & 31],
	).join("");
}

function publicDevice(
	device: Pick<RemoteDevice, (typeof deviceColumns)[number]>,
) {
	return { ...device, presence: "unknown" as const };
}

export const remoteRoutes = new Hono<HonoApp>();

remoteRoutes.use("*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	await next();
});

remoteRoutes.get("/capabilities", (c) => c.json({
	server: "worker",
	protocol: "manager-client.v1",
	server_capabilities: {
		manager_relay: c.env.REMOTE_RELAY || (c.env.REMOTE_RELAY_URL && c.env.REMOTE_RELAY_SECRET) ? "supported" : "unsupported",
		local_process: "unsupported",
		hosted_models: "supported",
		oidc: c.env.OIDC_PROVIDERS && c.env.OIDC_REDIRECT_URI ? "supported" : "unsupported",
		budget_preview: "supported",
	},
	privacy_modes: ["e2ee", "trusted_relay"],
	managers: ["sahayi", "kettu", "ovis", "orca"],
}));

remoteRoutes.post(
	"/pairings/redeem",
	bodyLimit({ maxSize: 2048 }),
	async (c) => {
		const parsed = redemption.safeParse(await c.req.json().catch(() => null));
		if (!parsed.success) throw badRequest("配对请求格式无效");

		const { code, name, platform } = parsed.data;
		const db = getDb(c.env);
		const codeHash = await sha256Hex(code);
		const nodeToken = `sahayi-node-${randomHex()}`;
		const tokenHash = await sha256Hex(nodeToken);
		const id = crypto.randomUUID();
		const now = new Date().toISOString();
		const device = await db
			.insertInto("remote_devices")
			.columns([
				"id",
				"user_id",
				"name",
				"platform",
				"pairing_hash",
				"token_hash",
				"created_at",
			])
			.expression((eb) =>
				eb
					.selectFrom("remote_pairings")
					.innerJoin("users", "users.id", "remote_pairings.user_id")
					.select([
						eb.val(id).as("id"),
						"remote_pairings.user_id",
						eb.val(name).as("name"),
						eb.val(platform).as("platform"),
						"remote_pairings.code_hash as pairing_hash",
						eb.val(tokenHash).as("token_hash"),
						eb.val(now).as("created_at"),
					])
					.where("remote_pairings.code_hash", "=", codeHash)
					.where("remote_pairings.expires_at", ">", now)
					.where("users.status", "=", "active"),
			)
			.onConflict((oc) => oc.column("pairing_hash").doNothing())
			.returning(deviceColumns)
			.executeTakeFirst();
		if (!device) throw notFound("配对码无效、已使用或已过期");

		return c.json({ device: publicDevice(device), node_token: nodeToken }, 201);
	},
);

remoteRoutes.route("/", configRoutes);

const accountOnly = requireAuth;

remoteRoutes.post(
	"/devices/:deviceId/connection-tickets",
	async (c, next) => {
		const token = c.req
			.header("authorization")
			?.match(/^Bearer (sahayi-node-[a-f0-9]{64})$/)?.[1];
		if (!token) return accountOnly(c, next);
		const device = await getDb(c.env)
			.selectFrom("remote_devices")
			.innerJoin("users", "users.id", "remote_devices.user_id")
			.select(["remote_devices.id", "remote_devices.last_seen_at"])
			.where("remote_devices.id", "=", c.req.param("deviceId"))
			.where("remote_devices.token_hash", "=", await sha256Hex(token))
			.where("remote_devices.revoked_at", "is", null)
			.where("users.status", "=", "active")
			.executeTakeFirst();
		if (!device) throw new ApiError(401, "unauthorized", "设备凭证无效");
		const data = await issueTicket(c.env, c.req.url, device.id, "node");
		const now = Date.now();
		const threshold = new Date(now - 5 * 60_000).toISOString();
		if (!device.last_seen_at || device.last_seen_at < threshold) {
			await getDb(c.env).updateTable("remote_devices")
				.set({ last_seen_at: new Date(now).toISOString() })
				.where("id", "=", device.id)
				.where("revoked_at", "is", null)
				.where((eb) => eb.or([eb("last_seen_at", "is", null), eb("last_seen_at", "<", threshold)]))
				.execute();
		}
		return c.json(data, 201);
	},
	async (c) => {
		if (c.get("apiKeyId")) throw forbidden("请使用账号会话管理设备");
		const device = await getDb(c.env)
			.selectFrom("remote_devices")
			.select("id")
			.where("id", "=", c.req.param("deviceId"))
			.where("user_id", "=", c.get("user")!.id)
			.where("revoked_at", "is", null)
			.executeTakeFirst();
		if (!device) throw notFound("设备不存在");
		return c.json(
			await issueTicket(c.env, c.req.url, device.id, "client"),
			201,
		);
	},
);

async function issueTicket(
	env: import("../env").AppEnv,
	requestUrl: string,
	deviceId: string,
	role: "node" | "client",
) {
	let socketUrl = new URL(`/api/remote/v1/socket/${deviceId}`, requestUrl);
	let ticket: { ticket: string; expires_at: string } | null;
	if (env.REMOTE_RELAY_URL) {
		const response = await callRelay(env, deviceId, "POST", role);
		if (response.status === 429) throw tooManyRequests("连接过于频繁");
		if (!response.ok)
			throw new ApiError(503, "relay_unavailable", "连接服务暂不可用");
		ticket = await response.json();
		socketUrl = new URL(
			`/api/remote/v1/socket/${deviceId}`,
			env.REMOTE_RELAY_URL,
		);
	} else {
		if (!env.REMOTE_RELAY)
			throw new ApiError(503, "relay_unavailable", "连接服务未配置");
		ticket = await env.REMOTE_RELAY.getByName(deviceId).issueTicket(
			role,
			deviceId,
		);
	}
	if (!ticket) throw tooManyRequests("连接过于频繁");
	socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
	return { ...ticket, socket_url: socketUrl.toString() };
}

function callRelay(
	env: import("../env").AppEnv,
	deviceId: string,
	method: "POST" | "DELETE",
	role?: "node" | "client",
) {
	if (!env.REMOTE_RELAY_URL || !env.REMOTE_RELAY_SECRET)
		throw new ApiError(503, "relay_unavailable", "连接服务未配置");
	const endpoint = URL.parse(
		`/internal/remote/v1/${deviceId}`,
		env.REMOTE_RELAY_URL,
	);
	if (!endpoint) throw new ApiError(503, "relay_unavailable", "中继地址无效");
	if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password)
		throw new ApiError(503, "relay_unavailable", "中继必须使用 HTTPS");
	return fetch(endpoint, {
		method,
		redirect: "error",
		signal: AbortSignal.timeout(5_000),
		headers: {
			authorization: `Bearer ${env.REMOTE_RELAY_SECRET}`,
			"content-type": "application/json",
		},
		body: role ? JSON.stringify({ role }) : undefined,
	});
}

remoteRoutes.use("*", accountOnly, async (c, next) => {
	if (c.get("apiKeyId")) throw forbidden("请使用账号会话管理设备");
	await next();
});

remoteRoutes.post("/pairings", async (c) => {
	const user = c.get("user")!;
	const code = pairingCode();
	const codeHash = await sha256Hex(code);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + pairingTtlMs).toISOString();
	const created = await getDb(c.env)
		.insertInto("remote_pairings")
		.values({ user_id: user.id, code_hash: codeHash, expires_at: expiresAt })
		.onConflict((oc) =>
			oc
				.column("user_id")
				.doUpdateSet({ code_hash: codeHash, expires_at: expiresAt })
				.where((eb) =>
					eb.or([
						eb("remote_pairings.expires_at", "<=", now.toISOString()),
						eb.exists(
							eb
								.selectFrom("remote_devices")
								.select("id")
								.whereRef(
									"remote_devices.pairing_hash",
									"=",
									"remote_pairings.code_hash",
								),
						),
					]),
				),
		)
		.returning("user_id")
		.executeTakeFirst();
	if (!created) throw tooManyRequests("请在现有配对码过期后重试");

	return c.json({ code, expires_at: expiresAt }, 201);
});

const locatorId = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/);
const recentSession = z.object({ device_id: z.string().uuid(), workspace_id: locatorId, runtime_id: locatorId, session_id: locatorId }).strict();

remoteRoutes.get("/recent-session", async (c) => {
	const session = await getDb(c.env).selectFrom("remote_recent_sessions as s")
		.innerJoin("remote_devices as d", "d.id", "s.device_id")
		.select(["s.device_id", "s.workspace_id", "s.runtime_id", "s.session_id"])
		.where("s.user_id", "=", c.get("user")!.id).whereRef("d.user_id", "=", "s.user_id")
		.where("d.revoked_at", "is", null).executeTakeFirst();
	return c.json({ session: session ?? null });
});

remoteRoutes.put("/recent-session", bodyLimit({ maxSize: 4096 }), async (c) => {
	const parsed = recentSession.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) throw badRequest("会话标识无效");
	const userId = c.get("user")!.id;
	const { device_id, workspace_id, runtime_id, session_id } = parsed.data;
	const saved = await getDb(c.env).insertInto("remote_recent_sessions")
		.columns(["user_id", "device_id", "workspace_id", "runtime_id", "session_id"])
		.expression((eb) => eb.selectFrom("remote_devices").select([
			"user_id", "id as device_id", eb.val(workspace_id).as("workspace_id"),
			eb.val(runtime_id).as("runtime_id"), eb.val(session_id).as("session_id"),
		]).where("id", "=", device_id).where("user_id", "=", userId).where("revoked_at", "is", null))
		.onConflict((oc) => oc.column("user_id").doUpdateSet(parsed.data))
		.returning("user_id").executeTakeFirst();
	if (!saved) throw notFound("设备不存在");
	return c.body(null, 204);
});

remoteRoutes.get("/devices", async (c) => {
	const devices = await getDb(c.env)
		.selectFrom("remote_devices")
		.select(deviceColumns)
		.where("user_id", "=", c.get("user")!.id)
		.where("revoked_at", "is", null)
		.orderBy("created_at", "desc")
		.orderBy("id", "asc")
		.execute();
	return c.json({ devices: devices.map(publicDevice) });
});

remoteRoutes.delete("/devices/:deviceId", async (c) => {
	const id = z.string().uuid().safeParse(c.req.param("deviceId"));
	if (!id.success) throw badRequest("设备 ID 格式无效");
	const updated = await getDb(c.env)
		.updateTable("remote_devices")
		.set({ revoked_at: new Date().toISOString() })
		.where("id", "=", id.data)
		.where("user_id", "=", c.get("user")!.id)
		.where("revoked_at", "is", null)
		.returning("id")
		.executeTakeFirst();
	if (!updated) {
		const existing = await getDb(c.env)
			.selectFrom("remote_devices")
			.select("id")
			.where("id", "=", id.data)
			.where("user_id", "=", c.get("user")!.id)
			.executeTakeFirst();
		if (!existing) throw notFound("设备不存在");
	}
	if (c.env.REMOTE_RELAY_URL) {
		const response = await callRelay(c.env, id.data, "DELETE");
		if (!response.ok)
			throw new ApiError(
				503,
				"relay_unavailable",
				"设备已注销，请重试以断开现有连接",
			);
	} else if (c.env.REMOTE_RELAY) {
		await c.env.REMOTE_RELAY.getByName(id.data).revoke();
	}
	return c.body(null, 204);
});
