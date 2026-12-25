import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
	await plugin.emit("network.ws.open", { id: socket.id });
	await flush();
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

async function freePort() {
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address();
	server.close();
	await once(server, "close");
	return port;
}

// A test-only Go module in the temporary directory drives the real client and
// relay. Only account lookup and the desktop Kettu host are substituted.
const relaySource = String.raw`package main
import (
 "context"
 "encoding/json"
 "fmt"
 "net/http"
 "net/http/httptest"
 "os"
 "sahayiai/remote/internal/relay"
 "sahayiai/remote/manager"
)
func main() {
 device := os.Getenv("TEST_DEVICE")
 center := relay.NewCenter()
 mux := http.NewServeMux()
 mux.Handle("GET /api/remote/v1/socket/{device}", center)
 mux.HandleFunc("POST /api/remote/v1/devices/{device}/connection-tickets", func(w http.ResponseWriter, r *http.Request) {
  var role string
  switch r.Header.Get("Authorization") {
  case "Bearer " + os.Getenv("TEST_NODE"): role = "node"
  case "Bearer " + os.Getenv("TEST_CLIENT"): role = "client"
  default: w.WriteHeader(401); return
  }
  if r.PathValue("device") != device {w.WriteHeader(404); return}
  ticket, status := center.Issue(device, role)
  ticket.SocketURL = "ws://"+r.Host+"/api/remote/v1/socket/"+device
  w.WriteHeader(status)
  json.NewEncoder(w).Encode(ticket)
 })
 srv := httptest.NewServer(mux)
 defer srv.Close()
 fmt.Println(srv.URL)
 input := json.NewDecoder(os.Stdin)
 for {
  var req manager.Request
  if input.Decode(&req) != nil {return}
  req.PairingKey = os.Getenv("SAHAYI_MANAGER_PAIRING_KEY")
  result, err := manager.Call(context.Background(),srv.URL,os.Getenv("TEST_CLIENT"),device,req)
  if err != nil {result = manager.Result{Error:"client_transport_failure"}}
  json.NewEncoder(os.Stdout).Encode(result)
 }
}`;

async function bounded(promise, what, ms = 5_000) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function startGoBridges(t, ports) {
	const dir = await mkdtemp(join(tmpdir(), "sahayi-kettu-test-"));
	const children = [];
	const sockets = [];
	t.after(async () => {
		for (const socket of sockets) socket.close();
		for (const { child, closed } of children.reverse()) {
			if (child.exitCode === null && child.signalCode === null) child.kill();
			await closed;
		}
		await rm(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const goRoot = fileURLToPath(new URL("../../../golang/", import.meta.url));
	const base = {};
	for (const k of ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"])
		if (process.env[k]) base[k] = process.env[k];
	const buildEnv = {
		...base,
		GOENV: "off",
		GOWORK: "off",
		GOPROXY: "off",
		GOTOOLCHAIN: "local",
	};
	for (const k of [
		"GOPATH",
		"GOROOT",
		"GOCACHE",
		"GOMODCACHE",
		"USERPROFILE",
		"LOCALAPPDATA",
		"HOME",
	])
		if (process.env[k]) buildEnv[k] = process.env[k];
	const ext = process.platform === "win32" ? ".exe" : "";
	const build = (cwd, name, target) =>
		promisify(execFile)(
			"go",
			[
				"build",
				cwd === dir ? "-mod=mod" : "-mod=readonly",
				"-o",
				join(dir, name + ext),
				target,
			],
			{ cwd, env: buildEnv, windowsHide: true, timeout: 90_000 },
		);
	await writeFile(
		join(dir, "go.mod"),
		`module sahayiai/remote/kettutest\n\ngo 1.25.0\nrequire sahayiai/remote v0.0.0\nreplace sahayiai/remote => ${JSON.stringify(goRoot)}\n`,
	);
	await writeFile(join(dir, "go.sum"), await readFile(join(goRoot, "go.sum")));
	await writeFile(join(dir, "main.go"), relaySource);
	await build(goRoot, "node", "./cmd/sahayi-node");
	await build(dir, "relay", ".");
	const config =
		process.platform === "darwin"
			? join(dir, "Library", "Application Support")
			: join(dir, "config");
	const secret = () => randomBytes(32).toString("hex");
	const device = "5bb1d9d2-bc0e-4b47-9830-b942c3ca859f";
	const nodeToken = secret();
	const env = {
		...base,
		HOME: dir,
		USERPROFILE: dir,
		APPDATA: config,
		XDG_CONFIG_HOME: config,
		SAHAYI_MANAGER_PAIRING_KEY: secret(),
	};
	function launch(name, args, extra) {
		const child = spawn(join(dir, name + ext), args, {
			cwd: dir,
			env: { ...env, ...extra },
			windowsHide: true,
			stdio: ["pipe", "pipe", "ignore"],
		});
		const closed = new Promise((resolve) => child.once("close", resolve));
		children.push({ child, closed });
		const lines = createInterface({ input: child.stdout })[
			Symbol.asyncIterator
		]();
		const read = async () => {
			const { value, done } = await bounded(
				lines.next(),
				`${name} response`,
				15_000,
			);
			if (done) throw new Error(`${name} exited before expected response`);
			return value;
		};
		return { child, read };
	}
	const relay = launch("relay", [], {
		TEST_DEVICE: device,
		TEST_NODE: nodeToken,
		TEST_CLIENT: secret(),
	});
	const server = await relay.read();
	assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/);
	const registration = join(config, "sahayi-node");
	await mkdir(registration, { recursive: true, mode: 0o700 });
	await writeFile(
		join(registration, "registration.json"),
		JSON.stringify({ server, device_id: device, node_token: nodeToken }),
		{ mode: 0o600 },
	);
	const args = [
		"serve",
		"--allow-replies",
		"--manager-pairing-key-file",
		"env:SAHAYI_MANAGER_PAIRING_KEY",
	];
	const local = {};
	const instances = ports.map((port, i) => {
		const name = `SAHAYI_KETTU_SECRET_TEST_${i}`;
		const id = `kettu-${i}`;
		local[name] = secret();
		args.push("--manager", `${id},kettu,${port},env:${name}`);
		return { id, url: `ws://127.0.0.1:${port}/kettu`, secret: local[name] };
	});
	// No connection to a pre-existing local listener: the node reports its
	// successful relay login only after it has bound both requested ports.
	const node = launch("node", args, local);
	assert.ok((await node.read()).includes("节点已连接"), "node not ready");
	const call = async (req) => {
		relay.child.stdin.write(`${JSON.stringify(req)}\n`);
		const result = JSON.parse(await relay.read());
		assert.ok(result.request_id, "no authenticated reply from node");
		return result;
	};
	return { instances, call, sockets };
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
	const frames = await receive(plugin, socket, { type: "ready", version: 1 });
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

test("manager.Call through loopback WS relay and paired Go node to two Kettu plugin sandboxes", async (t) => {
	const { instances, call, sockets } = await startGoBridges(t, [
		9761,
		await freePort(),
	]);
	const connect = async (url) => {
		const ws = new WebSocket(url, ["sahayi-manager-v1"]);
		sockets.push(ws);
		await bounded(once(ws, "open"), "plugin WebSocket");
		return ws;
	};
	const wrong = await connect(instances[0].url);
	const rejected = once(wrong, "close");
	wrong.send(
		JSON.stringify({
			type: "hello",
			version: 1,
			secret: instances[1].secret,
			capabilities: ["session.list"],
		}),
	);
	assert.equal(
		(await bounded(rejected, "wrong instance rejection"))[0].code,
		1008,
	);
	const manifest = JSON.parse(
		await readFile(join(directory, "plugin.json"), "utf8"),
	);
	const source = await readFile(join(directory, "sh.kettu", "main.js"), "utf8");
	const hosts = [];
	for (const { id, url, secret } of instances) {
		const sent = [];
		const host = { sent, drop: false, dropped: 0 };
		hosts.push(host);
		let ws;
		let markReady;
		const ready = new Promise((resolve) => {
			markReady = resolve;
		});
		const plugin = loadPluginFromSource(
			{ manifest, source },
			{
				settings: { url, allowWrite: true },
				secrets: { secret },
				sessions: instances.map((instance) =>
					session(instance.id, { archived: instance.id !== id }),
				),
				sessionsSend: async ({ id, text }) => {
					sent.push({ id, text });
					return null;
				},
				wsOpen: async (record) => {
					if (record.url !== url) throw new Error("unexpected loopback URL");
					ws = await connect(url);
					ws.addEventListener("message", async ({ data }) => {
						await plugin.emit("network.ws.message", {
							id: record.id,
							data,
							encoding: "text",
						});
						await flush();
						if (JSON.parse(data).type === "ready") markReady();
					});
					// The official host returns a socket ID before it emits the open event.
					setImmediate(() => plugin.emit("network.ws.open", { id: record.id }));
				},
				wsSend: ({ data }) => {
					if (host.drop && JSON.parse(data).type === "result") {
						host.dropped++;
						return;
					}
					ws.send(data);
				},
			},
		);
		await flush();
		assert.ok(
			plugin.wsSockets.size === 1,
			`${id} rejected the configured loopback endpoint`,
		);
		await bounded(ready, `${id} ready`);
		assert.ok(plugin.logs.every(({ text }) => !text.includes(secret)));
	}
	const list = await call({ action: "manager.list" });
	assert.deepEqual(
		list.managers.map(({ id, status }) => [id, status]),
		instances.map(({ id }) => [id, "online"]),
	);
	for (const { id } of instances) {
		const result = await call({ manager_id: id, action: "session.list" });
		assert.deepEqual(
			result.sessions.map((s) => s.id),
			[id],
		);
		const send = await call({
			manager_id: id,
			action: "session.send",
			session_id: id,
			text: `to-${id}`,
		});
		assert.equal(send.error, undefined);
		assert.equal(send.session_id, id);
	}
	const denied = await call({
		manager_id: instances[0].id,
		action: "session.send",
		session_id: instances[1].id,
		text: "wrong instance",
	});
	assert.equal(denied.error, "permission_denied");
	hosts.forEach(({ sent }, i) => {
		const { id } = instances[i];
		assert.deepEqual(sent, [{ id, text: `to-${id}` }]);
	});
	// Drop exactly one real plugin response to exercise the node's RPC deadline.
	hosts[0].drop = true;
	const timeout = await call({
		manager_id: instances[0].id,
		action: "session.list",
	});
	assert.equal(hosts[0].dropped, 1);
	assert.equal(timeout.error, "timeout");
	hosts[0].drop = false;
	const recovered = await call({
		manager_id: instances[0].id,
		action: "session.list",
	});
	assert.equal(recovered.sessions[0].id, instances[0].id);
});

test("hello waits for its own open event, ready v1 and a fresh socket on reconnect", async () => {
	const plugin = makePlugin();
	await flush();
	const [socket] = plugin.wsSockets.values();
	assert.ok(socket);
	assert.equal(plugin.wsSent.length, 0);
	await plugin.emit("network.ws.open", { id: "unrelated" });
	assert.equal(plugin.wsSent.length, 0);
	await plugin.emit("network.ws.open", { id: socket.id });
	await plugin.emit("network.ws.open", { id: socket.id });
	await flush();
	assert.equal(plugin.wsSent.length, 1);
	assert.equal(JSON.parse(plugin.wsSent[0].data).type, "hello");
	await receive(plugin, socket, { type: "ready", version: 2 });
	await plugin.emit("network.ws.error", {
		id: socket.id,
		message: "test disconnect",
	});
	await flush();
	await plugin.advance(1_000);
	await flush();
	const [next] = plugin.wsSockets.values();
	assert.ok(next && next.id !== socket.id);
	await plugin.emit("network.ws.open", { id: socket.id });
	assert.equal(plugin.wsSent.length, 1);
	await plugin.emit("network.ws.open", { id: next.id });
	await flush();
	assert.equal(plugin.wsSent.at(-1).id, next.id);
});

test("Kettu permits canonical loopback ports 1 through 65535 only", async () => {
	for (const port of [
		"1",
		"9761",
		"65535",
		"0",
		"01",
		"65536",
		"-1",
		"1.5",
		"+80",
		"",
	]) {
		const plugin = makePlugin({
			settings: { url: `ws://127.0.0.1:${port}/kettu` },
		});
		await flush();
		assert.equal(
			plugin.wsSockets.size,
			["1", "9761", "65535"].includes(port) ? 1 : 0,
			`port ${port}`,
		);
	}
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
	await plugin.emit("network.ws.open", { id: socket.id });
	await flush();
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
	await receive(plugin, socket, { type: "ready", version: 1 });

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
	await receive(plugin, socket, { type: "ready", version: 1 });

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
	await plugin.emit("network.ws.open", { id: socket.id });
	await flush();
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
	await receive(plugin, socket, { type: "ready", version: 1 });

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
	await receive(plugin, socket, { type: "ready", version: 1 });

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
	await receive(plugin, socket, { type: "ready", version: 1 });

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
	await receive(plugin, socket, { type: "ready", version: 1 });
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
