import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { AppEnv } from "../env";
import { randomHex, sha256Hex } from "../lib/crypto";

const ticketTtl = 30_000;
const frameLimit = 64 * 1024;
const id = z.string().uuid();
const auth = z
	.object({
		type: z.literal("auth"),
		version: z.literal(1),
		ticket: z.string().regex(/^[a-f0-9]{64}$/),
	})
	.strict();
const runtime = z
	.object({
		id,
		driver: z.string().min(1).max(80),
		status: z.enum(["available", "missing", "login_required", "unavailable"]),
		capabilities: z
			.array(
				z.enum([
					"terminal",
					"chat",
					"approval",
					"resume",
					"models",
					"configuration",
				]),
			)
			.max(6),
	})
	.strict();
const inventory = z
	.object({
		type: z.literal("inventory"),
		runtimes: z.array(runtime).max(32),
		workspaces: z
			.array(
				z
					.object({
						id,
						name: z.string().min(1).max(128),
						runtime_ids: z.array(id).max(32),
						writable: z.boolean().optional(),
						task_available: z.boolean().optional(),
					})
					.strict(),
			)
			.max(128),
		sessions: z
			.array(
				z
					.object({
						type: z.literal("session_state"),
						session_id: id,
						runtime_id: id,
						workspace_id: id,
						cursor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
						state: z.enum([
							"idle",
							"running",
							"waiting_for_user",
							"exited",
							"unavailable",
						]),
						title: z.string().max(200),
					})
					.strict(),
			)
			.max(32)
			.optional(),
	})
	.strict();
const refreshInventory = z
	.object({ type: z.literal("refresh_inventory") })
	.strict();
const resume = z
	.object({
		type: z.literal("resume"),
		session_id: id,
		after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
	})
	.strict();
const session = z
	.object({
		type: z.literal("session_state"),
		session_id: id,
		runtime_id: id,
		workspace_id: id,
		cursor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
		state: z.enum([
			"idle",
			"running",
			"waiting_for_user",
			"exited",
			"unavailable",
		]),
	})
	.strict();

const screen = z
	.object({
		type: z.literal("session_screen"),
		session_id: id,
		available: z.boolean(),
		reply_available: z.boolean().optional(),
		text: z.string().max(16000),
	})
	.strict();

const conversationRequest = z.object({
	type: z.enum(["session_create", "session_message", "session_history", "session_stop"]),
	request_id: id, workspace_id: id, runtime_id: id, session_id: id.optional(),
	text: z.string().max(8192).optional(),
}).strict().refine((frame) => frame.type === "session_create" || !!frame.session_id);
const workspaceRequest = z
	.object({
		type: z.enum(["file_list", "file_read", "file_write", "task_run", "session_reply"]),
		session_id: id.optional(),
		request_id: id,
		workspace_id: id,
		path: z.string().min(1).max(1024),
		text: z.string().max(8192).optional(),
		revision: z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.optional(),
	})
	.strict()
	.refine(
		(frame) =>
			frame.type !== "file_write" ||
			(frame.text !== undefined && frame.revision !== undefined),
	)
	.refine((frame) => frame.type !== "session_reply" || (frame.session_id !== undefined && !!frame.text?.trim()));
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const encrypted = {
	nonce: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
	ciphertext: z.string().min(22).max(64024).regex(/^[A-Za-z0-9_-]+$/),
};
const managerHandshake = z.object({
	type: z.literal("manager_handshake"), request_id: id, client_pub: publicKey,
}).strict();
const managerRequest = z.object({
	type: z.literal("manager_request"), request_id: id, ...encrypted,
}).strict();
const managerResult = { type: z.literal("manager_result"), request_id: id };
const managerResponse = z.union([
	z.object({ ...managerResult, node_pub: publicKey }).strict(),
	z.object({ ...managerResult, ...encrypted }).strict(),
	z.object({ ...managerResult, error: z.enum(["unauthorized", "expired", "duplicate", "unavailable", "busy"]) }).strict(),
]);
const fileRequest = z.union([workspaceRequest, conversationRequest, managerHandshake, managerRequest]);
const fileResponse = z
	.object({ type: z.literal("file_result"), request_id: id })
	.passthrough();

type Role = "node" | "client";
type SocketState = {
	role?: Role;
	deviceId: string;
	expiresAt: number;
	inventory?: string;
	screenSession?: string;
	fileRequestIds?: string[];
};

export class RemoteRelay extends DurableObject<AppEnv> {
	async issueTicket(role: Role, deviceId: string) {
		const ticket = randomHex();
		const key = await sha256Hex(ticket);
		const expiresAt = Date.now() + ticketTtl;
		const sql = this.ctx.storage.sql;
		if (
			sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'revoked'").toArray()
				.length
		)
			return null;
		sql.exec(
			"CREATE TABLE IF NOT EXISTS tickets (hash TEXT PRIMARY KEY, role TEXT NOT NULL, device_id TEXT NOT NULL, expires_at INTEGER NOT NULL)",
		);
		sql.exec("DELETE FROM tickets WHERE expires_at <= ?", Date.now());
		if (
			sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM tickets").one()
				.count >= 16
		)
			return null;
		sql.exec(
			"INSERT INTO tickets VALUES (?, ?, ?, ?)",
			key,
			role,
			deviceId,
			expiresAt,
		);
		return { ticket, expires_at: new Date(expiresAt).toISOString() };
	}

	async revoke() {
		const sql = this.ctx.storage.sql;
		sql.exec("CREATE TABLE IF NOT EXISTS revoked (marker INTEGER)");
		sql.exec("DROP TABLE IF EXISTS tickets");
		for (const socket of this.ctx.getWebSockets())
			socket.close(1008, "Device revoked");
	}

	async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
			return new Response(null, { status: 426 });
		const deviceId = new URL(request.url).pathname.split("/").at(-1) ?? "";
		if (!id.safeParse(deviceId).success)
			return new Response(null, { status: 400 });
		for (const socket of this.ctx.getWebSockets()) {
			const state = socket.deserializeAttachment() as SocketState;
			if (!state.role && state.expiresAt <= Date.now())
				socket.close(1008, "Authentication expired");
		}
		if (this.ctx.getWebSockets().length >= 12)
			return new Response(null, { status: 429 });
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({
			deviceId,
			expiresAt: Date.now() + ticketTtl,
		} satisfies SocketState);
		return new Response(null, {
			status: 101,
			webSocket: client,
			headers: { "Sec-WebSocket-Protocol": "sahayi-remote-v1" },
		});
	}

	async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
		if (typeof message !== "string" || message.length > frameLimit) {
			socket.close(1009, "Frame too large or unsupported");
			return;
		}
		const state = socket.deserializeAttachment() as SocketState;
		let value: unknown;
		try {
			value = JSON.parse(message);
		} catch {
			socket.close(1007, "Invalid JSON");
			return;
		}
		if (!state.role) {
			const parsed = auth.safeParse(value);
			if (!parsed.success || state.expiresAt <= Date.now()) {
				socket.close(1008, "Authentication required");
				return;
			}
			const key = await sha256Hex(parsed.data.ticket);
			const latest = socket.deserializeAttachment() as SocketState;
			if (
				socket.readyState !== WebSocket.OPEN ||
				latest.role ||
				latest.expiresAt <= Date.now()
			) {
				if (socket.readyState === WebSocket.OPEN)
					socket.close(1008, "Authentication already processed or expired");
				return;
			}
			const sql = this.ctx.storage.sql;
			const exists = sql
				.exec(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tickets'",
				)
				.toArray().length;
			const ticket = exists
				? sql
						.exec<{ role: Role }>(
							"DELETE FROM tickets WHERE hash = ? AND device_id = ? AND expires_at > ? RETURNING role",
							key,
							state.deviceId,
							Date.now(),
						)
						.toArray()[0]
				: undefined;
			if (!ticket) {
				socket.close(1008, "Invalid ticket");
				return;
			}
			if (ticket.role === "node") {
				for (const peer of this.peers("node")) {
					peer.serializeAttachment({ deviceId: state.deviceId, expiresAt: 0 });
					peer.close(1008, "Node connection replaced");
				}
			}
			socket.serializeAttachment({ ...state, role: ticket.role });
			socket.send(
				JSON.stringify({
					type: "ready",
					device_id: state.deviceId,
					connection_id: crypto.randomUUID(),
				}),
			);
			if (ticket.role === "client") {
				const node = this.peers("node")[0];
				const snapshot = (
					node?.deserializeAttachment() as SocketState | undefined
				)?.inventory;
				if (snapshot) socket.send(snapshot);
				socket.send(
					JSON.stringify({ type: "presence", online: Boolean(node) }),
				);
			} else {
				for (const peer of this.peers("client"))
					peer.send('{"type":"presence","online":true}');
			}
			return;
		}
		const file =
			state.role === "client" ? fileRequest.safeParse(value) : undefined;
		if (
			state.role === "client" &&
			(resume.safeParse(value).success ||
				file?.success ||
				refreshInventory.safeParse(value).success)
		) {
			const node = this.peers("node")[0];
			if (node) {
				const request = resume.safeParse(value);
				if (file?.success) {
					const { type, request_id } = file.data;
					const duplicate = this.peers("client").some((peer) =>
						(peer.deserializeAttachment() as SocketState).fileRequestIds?.includes(request_id),
					);
					if (duplicate || (state.fileRequestIds?.length ?? 0) >= 12) {
						socket.send(JSON.stringify({
							type: type.startsWith("manager_") ? "manager_result" : "file_result",
							request_id, error: duplicate ? "duplicate" : "busy",
						}));
						return;
					}
				}
				if (request.success)
					socket.serializeAttachment({
						...state,
						screenSession: request.data.session_id,
					});
				if (file?.success)
					socket.serializeAttachment({
						...state,
						fileRequestIds: [
							...(state.fileRequestIds ?? []),
							file.data.request_id,
						].slice(-12),
					});
				node.send(message);
			} else if (file?.success) {
				socket.send(
					JSON.stringify({
						type: managerRequest.safeParse(value).success || managerHandshake.safeParse(value).success ? "manager_result" : "file_result",
						request_id: file.data.request_id,
						error: "unavailable",
					}),
				);
			} else socket.send('{"type":"presence","online":false}');
			return;
		}
		if (state.role === "node") {
			const response = fileResponse.safeParse(value);
			const manager = managerResponse.safeParse(value);
			if (response.success || manager.success) {
				for (const peer of this.peers("client")) {
					const peerState = peer.deserializeAttachment() as SocketState;
					const requestId = manager.success
						? manager.data.request_id
						: response.success
							? response.data.request_id
							: "";
					if (!peerState.fileRequestIds?.includes(requestId))
						continue;
					peer.serializeAttachment({
						...peerState,
						fileRequestIds: peerState.fileRequestIds.filter((id) => id !== requestId),
					});
					peer.send(message);
				}
				return;
			}
			if (message.length <= 8000 && inventory.safeParse(value).success) {
				socket.serializeAttachment({ ...state, inventory: message });
			} else if (
				!session.safeParse(value).success &&
				!screen.safeParse(value).success
			) {
				socket.close(1008, "Unsupported node frame");
				return;
			}
			const snapshot = screen.safeParse(value);
			for (const peer of this.peers("client")) {
				const peerState = peer.deserializeAttachment() as SocketState;
				if (
					snapshot.success &&
					peerState.screenSession !== snapshot.data.session_id
				)
					continue;
				if (snapshot.success)
					peer.serializeAttachment({ ...peerState, screenSession: undefined });
				peer.send(message);
			}
			return;
		}
		socket.close(1008, "Unsupported client frame");
	}

	webSocketClose(socket: WebSocket, code: number, reason: string) {
		if (socket.readyState !== WebSocket.CLOSED) {
			if (
				code >= 1000 &&
				code <= 4999 &&
				![1004, 1005, 1006, 1015].includes(code)
			) {
				socket.close(code, reason);
			} else {
				socket.close();
			}
		}
		const state = socket.deserializeAttachment() as SocketState;
		if (
			state.role === "node" &&
			!this.peers("node").some((peer) => peer !== socket)
		) {
			for (const peer of this.peers("client"))
				peer.send('{"type":"presence","online":false}');
		}
	}

	private peers(role: Role) {
		return this.ctx
			.getWebSockets()
			.filter(
				(socket) =>
					socket.readyState === WebSocket.OPEN &&
					(socket.deserializeAttachment() as SocketState).role === role,
			);
	}
}
