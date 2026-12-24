import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	loadPlugin,
	loadPluginFromSource,
} from "../../../../.codebuddy/reference-repos/kettu/packages/plugin-api/testing.mjs";

const directory = fileURLToPath(new URL("..", import.meta.url));
const websocketUrl = "ws://127.0.0.1:9761/kettu";
const pairingSecret = "a".repeat(64);

function session(id, overrides = {}) {
	return {
		id,
		title: `Session ${id}`,
		project: "/project",
		agent: "codex",
		state: "ready",
		doing: null,
		parentId: null,
		createdAt: 1,
		updatedAt: 1,
		archived: false,
		origin: "user",
		...overrides,
	};
}

function makePlugin(options = {}) {
	return loadPlugin(directory, {
		...options,
		settings: { url: websocketUrl, allowWrite: false, ...options.settings },
		secrets: { secret: pairingSecret, ...options.secrets },
	});
}

async function flush() {
	for (let i = 0; i < 100; i += 1) await Promise.resolve();
}

async function readyPlugin(options = {}) {
	const plugin = makePlugin(options);
	await flush();
	const socket = [...plugin.wsSockets.values()][0];
	assert.ok(socket, "plugin must open its user-configured local websocket");
	return { plugin, socket };
}

async function receive(plugin, socket, value) {
	await plugin.emit("network.ws.message", {
		id: socket.id,
		data: JSON.stringify(value),
		encoding: "text",
	});
	await flush();
	return plugin.wsSent
		.filter((frame) => frame.id === socket.id)
		.map((frame) => JSON.parse(frame.data));
}

function lastResult(frames, id) {
	return frames.findLast((frame) => frame.type === "result" && frame.id === id);
}

test("manifest uses Kettu API v1, explicit loopback configuration, and a hidden pairing secret", async () => {
	const manifest = JSON.parse(
		await readFile(new URL("../plugin.json", import.meta.url), "utf8"),
	);
	const extension = manifest.extensions["sh.kettu"];
	const settings = new Map(
		extension.settings
			.filter((setting) => setting.key)
			.map((setting) => [setting.key, setting]),
	);

	assert.equal(extension.api, 1);
	assert.equal(extension.background.start, true);
	assert.ok(extension.permissions.includes("network.custom"));
	assert.equal(settings.get("url").type, "url");
	assert.equal(settings.get("secret").type, "secret");
	assert.match(
		settings.get("secret").description.en,
		/64-character hexadecimal/,
	);
	assert.equal(settings.get("allowWrite").default, false);
	assert.ok(!extension.permissions.includes("requests.answer"));
	assert.ok(!extension.permissions.includes("requests.decide"));
	assert.ok(!extension.permissions.includes("ssh"));
	assert.ok(!extension.permissions.includes("tools"));
	assert.ok(!extension.permissions.includes("files.anywhere"));
});

test("hello sends only negotiated read capabilities by default, and never logs the pairing secret", async () => {
	const { plugin, socket } = await readyPlugin({
		sessions: [
			session("mine"),
			session("archived", { archived: true }),
			session("subagent", { origin: "subagent" }),
		],
	});
	const frames = await receive(plugin, socket, { type: "ready" });
	const hello = frames[0];

	assert.deepEqual(hello, {
		type: "hello",
		version: 1,
		secret: pairingSecret,
		name: "Kettu",
		capabilities: ["session.list", "session.read"],
	});
	assert.ok(plugin.logs.every(({ text }) => !text.includes(pairingSecret)));

	const responses = await receive(plugin, socket, {
		type: "request",
		id: "list-1",
		action: "session.list",
	});
	assert.deepEqual(
		lastResult(responses, "list-1").sessions.map(({ id }) => id),
		["mine"],
	);
});

test("cannot send an oversized or remote WebSocket URL to Kettu", async () => {
	for (const url of [
		"ws://example.com/kettu",
		"wss://127.0.0.1:9761/kettu",
		"ws://127.0.0.1:9761/kettu?secret=embedded",
		"ws://127.0.0.1:9761/other",
		"ws://127.0.0.1:99999/kettu",
		"ws://127.999.0.1:9761/kettu",
		"ws://user:pass@127.0.0.1:9761/kettu",
	]) {
		const plugin = makePlugin({ settings: { url } });
		await flush();
		assert.equal(plugin.wsSockets.size, 0, `must reject ${url}`);
		assert.equal(plugin.wsSent.length, 0);
	}
});

test("rejects pairing secrets that do not match the local Node format", async () => {
	for (const secret of [
		"A".repeat(64),
		"g".repeat(64),
		"a".repeat(63),
		"a".repeat(65),
	]) {
		const plugin = makePlugin({ secrets: { secret } });
		await flush();
		assert.equal(plugin.wsSockets.size, 0);
		assert.equal(plugin.wsSent.length, 0);
	}
});

test("omits capabilities when their Kettu permissions are absent", async () => {
	const manifest = JSON.parse(
		await readFile(new URL("../plugin.json", import.meta.url), "utf8"),
	);
	manifest.extensions["sh.kettu"].permissions = manifest.extensions[
		"sh.kettu"
	].permissions.filter(
		(permission) =>
			permission !== "sessions.content" && permission !== "sessions.control",
	);
	const source = await readFile(
		new URL("../sh.kettu/main.js", import.meta.url),
		"utf8",
	);
	const plugin = loadPluginFromSource(
		{ manifest, source },
		{
			settings: { url: websocketUrl, allowWrite: true },
			secrets: { secret: pairingSecret },
		},
	);
	await flush();
	const socket = [...plugin.wsSockets.values()][0];
	assert.ok(socket);
	const hello = plugin.wsSent.map((frame) => JSON.parse(frame.data))[0];
	assert.deepEqual(hello.capabilities, ["session.list", "session.start"]);
});

test("reads only visible user sessions and returns at most eight UTF-8-bounded messages", async () => {
	const { plugin, socket } = await readyPlugin({
		sessions: [
			session("mine"),
			session("subagent", { origin: "subagent" }),
			session("archived", { archived: true }),
		],
		turns: {
			mine: [
				{
					number: 1,
					agent: "codex",
					user: "我".repeat(5_000),
					assistant: "🙂".repeat(3_000),
				},
			],
		},
	});
	await receive(plugin, socket, { type: "ready" });

	const allowed = await receive(plugin, socket, {
		type: "request",
		id: "read-1",
		action: "session.read",
		session_id: "mine",
	});
	const messages = lastResult(allowed, "read-1").messages;
	assert.ok(messages);
	assert.equal(messages.length, 2);
	assert.equal(messages[0].text, "我".repeat(2_730));
	assert.equal(Buffer.byteLength(messages[0].text, "utf8"), 8_190);
	assert.equal(Buffer.byteLength(messages[1].text, "utf8"), 8_192);

	const denied = await receive(plugin, socket, {
		type: "request",
		id: "read-2",
		action: "session.read",
		session_id: "subagent",
	});
	assert.equal(lastResult(denied, "read-2").error, "UNAUTHORIZED");
});

test("session writes stay disabled until explicit opt-in, even after handshake", async () => {
	const { plugin, socket } = await readyPlugin();
	await receive(plugin, socket, { type: "ready" });

	const response = await receive(plugin, socket, {
		type: "request",
		id: "disabled-1",
		action: "session.send",
		session_id: "session-1",
		text: "do work",
	});
	assert.equal(lastResult(response, "disabled-1").error, "WRITE_DISABLED");
	assert.deepEqual(plugin.sessionActions, []);
});

test("opt-in capabilities, Ask-only session start, workspace routing, and replay deduplication", async () => {
	let startCalls = 0;
	const { plugin, socket } = await readyPlugin({
		settings: { allowWrite: true },
		sessionsStart: async (options) => {
			startCalls += 1;
			assert.deepEqual(options, {
				prompt: "run tests",
				mode: "ask",
				title: "run tests",
				project: "/project",
			});
			return session("started");
		},
	});
	const hello = plugin.wsSent
		.map((frame) => JSON.parse(frame.data))
		.find((frame) => frame.type === "hello");
	assert.deepEqual(hello.capabilities, [
		"session.list",
		"session.read",
		"session.start",
		"session.send",
		"session.stop",
	]);
	await receive(plugin, socket, { type: "ready" });

	const request = {
		type: "request",
		id: "write-1",
		action: "session.start",
		text: "run tests",
		workspace: "/project",
	};
	const first = await receive(plugin, socket, request);
	const second = await receive(plugin, socket, request);

	assert.equal(lastResult(first, "write-1").session_id, "started");
	assert.equal(lastResult(second, "write-1").session_id, "started");
	assert.equal(startCalls, 1);
});

test("replayed write IDs remain idempotent across reloads and unfinished writes stay unknown", async () => {
	const storage = {
		"completed-session-writes-v1": {
			completed: [
				{
					id: "persisted-1",
					action: "session.start",
					result: { session_id: "started-before-reload" },
				},
			],
			pending: [{ id: "unknown-1", action: "session.start" }],
		},
	};
	const { plugin, socket } = await readyPlugin({
		settings: { allowWrite: true },
		storage,
	});
	await receive(plugin, socket, { type: "ready" });

	const completed = await receive(plugin, socket, {
		type: "request",
		id: "persisted-1",
		action: "session.start",
		text: "do not start again",
	});
	const unknown = await receive(plugin, socket, {
		type: "request",
		id: "unknown-1",
		action: "session.start",
		text: "possibly started before reload",
	});

	assert.equal(
		lastResult(completed, "persisted-1").session_id,
		"started-before-reload",
	);
	assert.equal(lastResult(unknown, "unknown-1").error, "UNKNOWN");
	assert.deepEqual(plugin.sessionActions, []);
});

test("changed notifications are coalesced", async () => {
	const { plugin, socket } = await readyPlugin({ sessions: [session("mine")] });
	await receive(plugin, socket, { type: "ready" });

	await plugin.emit("session.activityChanged", {
		session: session("mine", { state: "running" }),
	});
	await plugin.emit("session.turnEnded", { session: session("mine") });
	await plugin.advance(400);
	await flush();

	assert.equal(
		plugin.wsSent.filter((frame) => JSON.parse(frame.data).type === "changed")
			.length,
		1,
	);
});

test("session snapshots are split before a WebSocket frame can exceed 64 KiB", async () => {
	const sessions = Array.from({ length: 160 }, (_, i) =>
		session(`s-${i}`, { title: "标".repeat(160) }),
	);
	const { plugin, socket } = await readyPlugin({ sessions });
	await receive(plugin, socket, { type: "ready" });
	const frames = await receive(plugin, socket, {
		type: "request",
		id: "list-large",
		action: "session.list",
	});
	const result = lastResult(frames, "list-large");

	assert.equal(result.error, undefined);
	assert.ok(result.sessions.length > 0);
	assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") < 65_536);
});
