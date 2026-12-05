import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { remoteRoutes } from "./remote";
import type { AppEnv } from "../env";

vi.mock("../middleware/auth", () => ({
	requireAuth: async (c: any, next: () => Promise<void>) => {
		c.set("user", { id: c.req.header("x-test-user") ?? "owner" });
		c.set("apiKeyId", c.req.header("x-api-key") ?? null);
		await next();
	},
}));

const db = new DatabaseSync(":memory:");
const env = {
	DB: {
		prepare(query: string) {
			const stmt = db.prepare(query);
			return {
				bind(...values: string[]) {
					return {
						all: async () => ({
							success: true,
							results: stmt.all(...values),
							meta: {},
						}),
					};
				},
			};
		},
	},
} as unknown as AppEnv;

beforeAll(() => {
	db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, status TEXT NOT NULL)");
	db.exec("INSERT INTO users VALUES ('owner', 'active'), ('other', 'active')");
	db.exec(
		readFileSync(
			new URL("../../migrations/0012_remote_devices.sql", import.meta.url),
			"utf8",
		),
	);
	db.exec(readFileSync(new URL("../../migrations/0013_recent_session.sql", import.meta.url), "utf8"));
	remoteRoutes.onError((error, c) => {
		const status = "status" in error ? error.status : 500;
		return c.json({ message: error.message }, status as 400);
	});
});

afterAll(() => db.close());

it("registers once, lists only owned devices and hides revoked devices", async () => {
	const issue = () =>
		remoteRoutes.request("/pairings", { method: "POST" }, env);
	const pairing = await issue();
	expect(pairing.status).toBe(201);
	expect((await issue()).status).toBe(429);
	const { code } = (await pairing.json()) as { code: string };
	const redeem = () =>
		remoteRoutes.request(
			"/pairings/redeem",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code, name: "Test node", platform: "windows" }),
			},
			env,
		);
	const attempts = await Promise.all([redeem(), redeem()]);
	expect(attempts.map((res) => res.status).sort()).toEqual([201, 404]);
	const registration = (await attempts
		.find((res) => res.status === 201)!
		.json()) as {
		node_token: string;
		device: { id: string; name: string; presence: string };
	};
	expect(registration.node_token).toMatch(/^pika-node-[a-f0-9]{64}$/);
	expect(registration.device).toMatchObject({
		name: "Test node",
		presence: "unknown",
	});
	expect(
		await (await remoteRoutes.request("/devices", {}, env)).json(),
	).toEqual({ devices: [registration.device] });
	expect(
		(
			await remoteRoutes.request(
				"/devices",
				{ headers: { "x-api-key": "model-key" } },
				env,
			)
		).status,
	).toBe(403);
	const path = `/devices/${registration.device.id}`;
	const bookmark = { device_id: registration.device.id, workspace_id: "ws", runtime_id: "codex", session_id: "one" };
	const save = (user: string, session_id: string) => remoteRoutes.request("/recent-session", {
		method: "PUT", headers: { "Content-Type": "application/json", "x-test-user": user },
		body: JSON.stringify({ ...bookmark, session_id }),
	}, env);
	const latest = async (user: string) => (await remoteRoutes.request("/recent-session", { headers: { "x-test-user": user } }, env)).json();
	expect(await latest("owner")).toEqual({ session: null });
	expect((await save("owner", "one")).status).toBe(204);
	expect((await save("owner", "two")).status).toBe(204);
	expect((await save("other", "foreign")).status).toBe(404);
	expect(await latest("other")).toEqual({ session: null });
	expect(await latest("owner")).toEqual({ session: { ...bookmark, session_id: "two" } });
	const issueTicket = (headers: Record<string, string>) =>
		remoteRoutes.request(
			`${path}/connection-tickets`,
			{ method: "POST", headers },
			env,
		);
	const nodeHeaders = { authorization: `Bearer ${registration.node_token}` };
	expect((await issueTicket(nodeHeaders)).status).toBe(503);
	const relayOrigin = "https://relay.example.invalid";
	const relaySecret = "fixture-relay-secret";
	const upstream = vi
		.spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(
			Response.json(
				{ ticket: "a".repeat(64), expires_at: "2099-01-01T00:00:00.000Z" },
				{ status: 201 },
			),
		);
	try {
		const result = await remoteRoutes.request(
			`${path}/connection-tickets`,
			{ method: "POST", headers: nodeHeaders },
			{
				...env,
				REMOTE_RELAY_URL: relayOrigin,
				REMOTE_RELAY_SECRET: relaySecret,
			},
		);
		expect(result.status).toBe(201);
		expect(await result.json()).toMatchObject({
			socket_url: `wss://relay.example.invalid/api/remote/v1/socket/${registration.device.id}`,
		});
		expect(upstream).toHaveBeenCalledWith(
			new URL(`/internal/remote/v1/${registration.device.id}`, relayOrigin),
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({ role: "node" }),
			}),
		);
	} finally {
		upstream.mockRestore();
	}
	expect((await issueTicket({ "x-test-user": "other" })).status).toBe(404);
	expect((await issueTicket({ "x-api-key": "model-key" })).status).toBe(403);
	expect(
		(
			await remoteRoutes.request(
				path,
				{ method: "DELETE", headers: { "x-test-user": "other" } },
				env,
			)
		).status,
	).toBe(404);
	expect(
		(await remoteRoutes.request(path, { method: "DELETE" }, env)).status,
	).toBe(204);
	expect(
		await (await remoteRoutes.request("/devices", {}, env)).json(),
	).toEqual({ devices: [] });
	expect(await latest("owner")).toEqual({ session: null });
	expect((await save("owner", "revoked")).status).toBe(404);
	expect((await issue()).status).toBe(201);
});
