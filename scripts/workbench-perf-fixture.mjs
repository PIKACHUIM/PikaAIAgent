// Loopback-only synthetic node and REST responses for the smoke runner.
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { WebSocketServer } = require(process.env.WS_LIB || "ws");
const root = path.resolve(process.argv[2]);
const ids = {
	device_id: "perf-device",
	workspace_id: "perf-workspace",
	runtime_id: "perf-runtime",
	session_id: "perf-session",
};
const messages = [];
const server = http.createServer(async (req, res) => {
	const route = new URL(req.url, "http://127.0.0.1").pathname;
	if (route.startsWith("/api/")) {
		const result = route.endsWith("/devices")
			? {
					devices: [
						{
							id: ids.device_id,
							name: "Loopback fixture",
							platform: "linux",
							presence: "online",
						},
					],
				}
			: route.endsWith("/connection-tickets")
				? { ticket: "fixture", socket_url: "ws://127.0.0.1:4891/relay" }
				: { session: ids, conversations: [], models: [] };
		res.writeHead(200, { "content-type": "application/json" });
		return res.end(JSON.stringify(result));
	}
	const file =
		route.startsWith("/assets/") && /^\/assets\/[\w.-]+$/.test(route)
			? route.slice(1)
			: "index.html";
	try {
		const body = await readFile(path.join(root, file));
		res.writeHead(200, {
			"content-type":
				{
					".html": "text/html",
					".css": "text/css",
					".js": "text/javascript",
					".png": "image/png",
				}[path.extname(file)] || "application/octet-stream",
		});
		res.end(body);
	} catch {
		res.writeHead(404);
		res.end();
	}
});
new WebSocketServer({ server, path: "/relay" }).on("connection", (ws) =>
	ws.on("message", (raw) => {
		let m;
		try {
			m = JSON.parse(raw);
		} catch {
			return ws.close();
		}
		const send = (o) => ws.send(JSON.stringify(o));
		if (m.type === "auth")
			return send({ type: "ready", device_id: ids.device_id });
		if (m.type === "refresh_inventory")
			return send({
				type: "inventory",
				workspaces: [
					{ id: ids.workspace_id, name: "Perf", runtime_ids: [ids.runtime_id] },
				],
				runtimes: [
					{
						id: ids.runtime_id,
						driver: "codex",
						status: "available",
						capabilities: ["chat"],
					},
				],
				sessions: [{ ...ids, title: "Perf", state: "idle" }],
			});
		if (m.type === "session_message")
			messages.push(
				{ role: "user", text: m.text },
				{ role: "assistant", text: "OK" },
			);
		send({
			type: "file_result",
			request_id: m.request_id,
			session_id: ids.session_id,
			state: "idle",
			messages,
		});
	}),
);
server.listen(4891, "127.0.0.1", () =>
	console.log(
		JSON.stringify({
			origin: "http://127.0.0.1:4891",
			userId: "perf-user",
			active: [ids],
		}),
	),
);
