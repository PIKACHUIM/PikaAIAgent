// @ts-check
/// <reference types="@kettuai/plugin-api" />

const PROTOCOL_VERSION = 1;
const NAME = "Kettu";
const WEBSOCKET_PROTOCOL = "sahayi-manager-v1";
const MAX_FRAME_BYTES = 65_536;
const MAX_TEXT_BYTES = 8_192;
const MAX_IN_FLIGHT = 64;
const MAX_REPLAY_IDS = 128;
const REPLAY_STORAGE_KEY = "completed-session-writes-v1";
const BACKOFF_INITIAL_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
const READY_TIMEOUT_MS = 10_000;
const SESSION_EVENTS = [
	"session.started",
	"session.renamed",
	"session.archived",
	"session.unarchived",
	"session.activityChanged",
	"session.needsUser",
	"session.output",
	"session.turnEnded",
];
const WRITE_ACTIONS = ["session.start", "session.send", "session.stop"];

let socketId = null;
let pendingHello = null;
let isReady = false;
let reconnectTimer = null;
let readyTimer = null;
let changeTimer = null;
let retryAttempt = 0;
let connectionRevision = 0;
let changedWhileSending = false;
let changeSending = false;
let mutationHistoryLoaded = false;
let completedMutations = [];
let pendingMutationIds = [];
let capabilities = [];
let writeEnabled = false;
/** @type {Map<string, true>} */
const inFlight = new Map();

/** Counts UTF-8 bytes without assuming TextEncoder is available in QuickJS. */
function utf8Length(text) {
	let bytes = 0;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (code <= 0x7f) bytes += 1;
		else if (code <= 0x7ff) bytes += 2;
		else if (
			code >= 0xd800 &&
			code <= 0xdbff &&
			i + 1 < text.length &&
			text.charCodeAt(i + 1) >= 0xdc00 &&
			text.charCodeAt(i + 1) <= 0xdfff
		) {
			bytes += 4;
			i += 1;
		} else bytes += 3;
	}
	return bytes;
}

/** Trims on code point boundaries and never returns more than maxBytes of UTF-8 text. */
function trimUtf8(text, maxBytes = MAX_TEXT_BYTES) {
	if (typeof text !== "string" || maxBytes <= 0) return "";
	let end = 0;
	let bytes = 0;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		let width = 1;
		let cost = 0;
		if (code <= 0x7f) cost = 1;
		else if (code <= 0x7ff) cost = 2;
		else if (
			code >= 0xd800 &&
			code <= 0xdbff &&
			i + 1 < text.length &&
			text.charCodeAt(i + 1) >= 0xdc00 &&
			text.charCodeAt(i + 1) <= 0xdfff
		) {
			cost = 4;
			width = 2;
		} else cost = 3;
		if (bytes + cost > maxBytes) break;
		bytes += cost;
		end = i + width;
		if (width === 2) i += 1;
	}
	return text.slice(0, end);
}

function asObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value
		: null;
}

/** Requires the exact loopback address the local Node host binds. */
function validLoopbackUrl(value) {
	if (typeof value !== "string") return false;
	const match = /^ws:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/kettu$/.exec(value);
	return match !== null && Number(match[1]) <= 65535;
}

function stateOf(state) {
	if (state === "ready") return "idle";
	if (state === "starting" || state === "running") return "running";
	if (state === "awaiting_permission" || state === "auth_required")
		return "waiting_for_user";
	if (state === "closed" || state === "failed") return "exited";
	return "unavailable";
}

async function sendFrame(target, frame) {
	if (!target) return false;
	let payload = JSON.stringify(frame);
	if (utf8Length(payload) > MAX_FRAME_BYTES && Array.isArray(frame.messages)) {
		for (
			let limit = Math.floor(MAX_TEXT_BYTES * 0.75);
			limit > 0 && utf8Length(payload) > MAX_FRAME_BYTES;
			limit = Math.floor(limit * 0.75)
		) {
			for (const message of frame.messages)
				message.text = trimUtf8(message.text, limit);
			payload = JSON.stringify(frame);
		}
		while (frame.messages.length > 0 && utf8Length(payload) > MAX_FRAME_BYTES) {
			frame.messages.pop();
			payload = JSON.stringify(frame);
		}
	}
	if (utf8Length(payload) > MAX_FRAME_BYTES && Array.isArray(frame.sessions)) {
		while (frame.sessions.length > 0 && utf8Length(payload) > MAX_FRAME_BYTES) {
			frame.sessions.pop();
			payload = JSON.stringify(frame);
		}
	}
	if (utf8Length(payload) > MAX_FRAME_BYTES) {
		payload = JSON.stringify({
			type: "result",
			id: typeof frame.id === "string" ? frame.id : "",
			error: "TOO_LARGE",
		});
	}
	try {
		await kettu.call("network.ws.send", { id: target, data: payload });
		return true;
	} catch {
		connectionLost(target);
		return false;
	}
}

function clearConnectionTimers() {
	if (reconnectTimer !== null) clearTimeout(reconnectTimer);
	if (readyTimer !== null) clearTimeout(readyTimer);
	if (changeTimer !== null) clearTimeout(changeTimer);
	reconnectTimer = null;
	readyTimer = null;
	changeTimer = null;
}

function scheduleReconnect(revision) {
	if (revision !== connectionRevision || reconnectTimer !== null) return;
	const delay = Math.min(
		BACKOFF_INITIAL_MS * 2 ** Math.min(retryAttempt, 10),
		BACKOFF_MAX_MS,
	);
	retryAttempt += 1;
	reconnectTimer = setTimeout(() => {
		reconnectTimer = null;
		if (revision === connectionRevision) void openConnection(revision);
	}, delay);
}

function connectionLost(target) {
	if (target !== socketId) return;
	const oldSocket = socketId;
	const revision = connectionRevision;
	socketId = null;
	pendingHello = null;
	isReady = false;
	clearConnectionTimers();
	if (oldSocket)
		void kettu.call("network.ws.close", { id: oldSocket }).catch(() => {});
	scheduleReconnect(revision);
}

async function loadReplayHistory() {
	if (mutationHistoryLoaded) return;
	mutationHistoryLoaded = true;
	try {
		const saved = asObject(await kettu.call("storage.get", REPLAY_STORAGE_KEY));
		if (
			saved &&
			Array.isArray(saved.completed) &&
			Array.isArray(saved.pending)
		) {
			completedMutations = saved.completed
				.filter(
					(item) =>
						asObject(item) &&
						typeof item.id === "string" &&
						asObject(item.result),
				)
				.slice(-MAX_REPLAY_IDS);
			pendingMutationIds = saved.pending
				.filter(
					(item) =>
						asObject(item) &&
						typeof item.id === "string" &&
						WRITE_ACTIONS.includes(item.action),
				)
				.slice(-MAX_IN_FLIGHT);
		}
	} catch {
		completedMutations = [];
		pendingMutationIds = [];
	}
}

async function openConnection(revision) {
	if (revision !== connectionRevision || socketId !== null) return;
	let url;
	let secret;
	try {
		url = await kettu.call("settings.get", "url");
		secret = await kettu.call("settings.secret", "secret");
	} catch {
		return;
	}
	if (revision !== connectionRevision) return;
	if (
		!validLoopbackUrl(url) ||
		typeof secret !== "string" ||
		!/^[0-9a-f]{64}$/.test(secret)
	) {
		try {
			await kettu.call(
				"status.set",
				"Configure a loopback URL and pairing secret",
			);
		} catch {}
		return;
	}
	await loadReplayHistory();
	if (revision !== connectionRevision) return;
	try {
		const allowWrite = await kettu.call("settings.get", "allowWrite");
		const listed = await kettu.call("tools.list");
		const available = new Set(listed.tools.map((tool) => tool.name));
		writeEnabled = allowWrite === true;
		const nextCapabilities = [];
		const canList = available.has("list_sessions");
		if (canList) nextCapabilities.push("session.list");
		if (
			canList &&
			(available.has("get_session") || available.has("read_session_history"))
		)
			nextCapabilities.push("session.read");
		if (writeEnabled && available.has("start_session"))
			nextCapabilities.push("session.start");
		if (writeEnabled && canList && available.has("send_message"))
			nextCapabilities.push("session.send");
		if (writeEnabled && canList && available.has("stop_session"))
			nextCapabilities.push("session.stop");
		capabilities = nextCapabilities;
		if (revision !== connectionRevision) return;
		const opened = await kettu.call("network.ws.open", {
			url,
			protocols: [WEBSOCKET_PROTOCOL],
		});
		if (revision !== connectionRevision) {
			void kettu.call("network.ws.close", { id: opened.id }).catch(() => {});
			return;
		}
		socketId = opened.id;
		readyTimer = setTimeout(() => {
			if (socketId === opened.id && !isReady) connectionLost(opened.id);
		}, READY_TIMEOUT_MS);
		pendingHello = {
			id: opened.id,
			frame: {
				type: "hello",
				version: PROTOCOL_VERSION,
				secret,
				name: NAME,
				capabilities: [...capabilities],
			},
		};
		secret = "";
	} catch {
		if (revision === connectionRevision && socketId === null)
			scheduleReconnect(revision);
	}
}

async function restartConnection() {
	connectionRevision += 1;
	clearConnectionTimers();
	changedWhileSending = false;
	const oldSocket = socketId;
	socketId = null;
	pendingHello = null;
	isReady = false;
	if (oldSocket)
		void kettu.call("network.ws.close", { id: oldSocket }).catch(() => {});
	void openConnection(connectionRevision);
}

function queueChanged() {
	if (!isReady || !socketId || changeTimer !== null) return;
	changeTimer = setTimeout(() => {
		changeTimer = null;
		void sendChanged();
	}, 400);
}

async function sendChanged() {
	if (!isReady || !socketId) return;
	if (changeSending) {
		changedWhileSending = true;
		return;
	}
	changeSending = true;
	const target = socketId;
	try {
		await kettu.call("network.ws.send", {
			id: target,
			data: JSON.stringify({ type: "changed" }),
		});
	} catch {
		connectionLost(target);
	} finally {
		changeSending = false;
		if (changedWhileSending) {
			changedWhileSending = false;
			void queueChanged();
		}
	}
}

function errorCode(error) {
	if (error instanceof Error && /no session/i.test(error.message))
		return "NOT_FOUND";
	if (
		error instanceof Error &&
		/permission|not allowed|did not start/i.test(error.message)
	)
		return "UNAUTHORIZED";
	return "UPSTREAM_ERROR";
}

async function persistMutations() {
	await kettu.call("storage.set", REPLAY_STORAGE_KEY, {
		completed: completedMutations,
		pending: pendingMutationIds,
	});
}

async function runMutation(id, action, run) {
	const completed = completedMutations.find((item) => item.id === id);
	if (completed)
		return completed.action === action
			? completed.result
			: { error: "DUPLICATE" };
	if (pendingMutationIds.some((item) => item.id === id))
		return { error: "UNKNOWN" };
	if (pendingMutationIds.length >= MAX_IN_FLIGHT) return { error: "BUSY" };
	pendingMutationIds.push({ id, action });
	try {
		await persistMutations();
	} catch {
		pendingMutationIds = pendingMutationIds.filter((item) => item.id !== id);
		return { error: "STORAGE_ERROR" };
	}
	const result = await run();
	pendingMutationIds = pendingMutationIds.filter((item) => item.id !== id);
	completedMutations.push({ id, action, result });
	if (completedMutations.length > MAX_REPLAY_IDS) completedMutations.shift();
	try {
		await persistMutations();
	} catch {
		// Keep the successful in-memory result; the durable pending record blocks an unsafe replay.
	}
	return result;
}

async function visibleUserSession(id) {
	const session = await kettu.call("sessions.get", id);
	return session.origin === "user" && !session.archived;
}

function sessionSummary(session) {
	return {
		id: trimUtf8(session.id, 800),
		title: trimUtf8(
			typeof session.title === "string" ? session.title : "",
			512,
		),
		agent: trimUtf8(session.agent, 128),
		state: stateOf(session.state),
	};
}

async function executeRequest(request, allowWrite) {
	const action = request.action;
	if (typeof action !== "string") return { error: "INVALID_REQUEST" };
	if (
		WRITE_ACTIONS.includes(action) &&
		(allowWrite !== true || writeEnabled !== true)
	)
		return { error: "WRITE_DISABLED" };
	if (!["session.list", "session.read", ...WRITE_ACTIONS].includes(action))
		return { error: "UNSUPPORTED_ACTION" };
	if (!capabilities.includes(action)) return { error: "UNAUTHORIZED" };
	if (
		action !== "session.list" &&
		(typeof request.session_id !== "string" ||
			request.session_id.length === 0 ||
			request.session_id.length > 200)
	) {
		if (action !== "session.start") return { error: "INVALID_REQUEST" };
	}
	try {
		if (action === "session.list") {
			const { sessions } = await kettu.call("sessions.list", {
				origins: ["user"],
				includeArchived: false,
				limit: 100,
			});
			return { sessions: sessions.map(sessionSummary) };
		}
		if (action === "session.read") {
			if (!(await visibleUserSession(request.session_id)))
				return { error: "UNAUTHORIZED" };
			const { turns } = await kettu.call("sessions.read", {
				id: request.session_id,
				limit: 8,
			});
			const messages = [];
			for (const turn of turns) {
				if (typeof turn.user === "string" && turn.user.length > 0)
					messages.push({ role: "user", text: trimUtf8(turn.user) });
				if (typeof turn.assistant === "string" && turn.assistant.length > 0)
					messages.push({ role: "assistant", text: trimUtf8(turn.assistant) });
			}
			return { messages };
		}
		if (action === "session.start") {
			if (
				typeof request.text !== "string" ||
				trimUtf8(request.text).length === 0
			)
				return { error: "INVALID_ARGUMENT" };
			if (
				request.workspace !== undefined &&
				(typeof request.workspace !== "string" ||
					utf8Length(request.workspace) > 4_096)
			)
				return { error: "INVALID_ARGUMENT" };
			return await runMutation(request.id, action, async () => {
				const options = {
					prompt: trimUtf8(request.text),
					mode: "ask",
					title: trimUtf8(request.text, 120),
				};
				if (request.workspace !== undefined)
					options.project = request.workspace;
				const session = await kettu.call("sessions.start", options);
				return { session_id: trimUtf8(session.id, 256) };
			});
		}
		if (action === "session.send" || action === "session.stop") {
			if (
				action === "session.send" &&
				(typeof request.text !== "string" ||
					trimUtf8(request.text).length === 0)
			)
				return { error: "INVALID_ARGUMENT" };
			if (!(await visibleUserSession(request.session_id)))
				return { error: "UNAUTHORIZED" };
			return await runMutation(request.id, action, async () => {
				if (action === "session.send")
					await kettu.call("sessions.send", {
						id: request.session_id,
						text: trimUtf8(request.text),
					});
				else await kettu.call("sessions.stop", { id: request.session_id });
				return { session_id: request.session_id };
			});
		}
		return { error: "UNSUPPORTED_ACTION" };
	} catch (error) {
		return { error: errorCode(error) };
	}
}

async function handleRequest(target, request) {
	if (
		!isReady ||
		target !== socketId ||
		typeof request.id !== "string" ||
		request.id.length === 0 ||
		utf8Length(request.id) > 128
	)
		return;
	if (inFlight.has(request.id)) return;
	if (inFlight.size >= MAX_IN_FLIGHT) {
		void sendFrame(target, { type: "result", id: request.id, error: "BUSY" });
		return;
	}
	inFlight.set(request.id, true);
	try {
		const allowWrite = await kettu.call("settings.get", "allowWrite");
		const completed =
			WRITE_ACTIONS.includes(request.action) &&
			completedMutations.find((item) => item.id === request.id);
		if (completed) {
			const result =
				completed.action === request.action
					? completed.result
					: { error: "DUPLICATE" };
			void sendFrame(target, { type: "result", id: request.id, ...result });
			return;
		}
		if (pendingMutationIds.some((item) => item.id === request.id)) {
			void sendFrame(target, {
				type: "result",
				id: request.id,
				error: "UNKNOWN",
			});
			return;
		}
		const result = await executeRequest(request, allowWrite === true);
		if (target === socketId && isReady)
			void sendFrame(target, { type: "result", id: request.id, ...result });
	} finally {
		inFlight.delete(request.id);
	}
}

function handleMessage(event) {
	if (
		event.id !== socketId ||
		event.encoding !== "text" ||
		typeof event.data !== "string"
	)
		return;
	if (utf8Length(event.data) > MAX_FRAME_BYTES) {
		connectionLost(event.id);
		return;
	}
	let message;
	try {
		message = asObject(JSON.parse(event.data));
	} catch {
		return;
	}
	if (!message) return;
	if (message.type === "ready" && !isReady) {
		isReady = true;
		retryAttempt = 0;
		if (readyTimer !== null) clearTimeout(readyTimer);
		readyTimer = null;
		return;
	}
	if (!isReady || message.type !== "request") return;
	void handleRequest(event.id, message);
}

kettu.on("network.ws.open", ({ id }) => {
	if (id !== socketId || !pendingHello || pendingHello.id !== id) return;
	const pending = pendingHello;
	pendingHello = null;
	void sendFrame(id, pending.frame);
	pending.frame.secret = "";
});
kettu.on("network.ws.message", handleMessage);
kettu.on("network.ws.close", ({ id }) => connectionLost(id));
kettu.on("network.ws.error", ({ id }) => connectionLost(id));
kettu.on("settings.changed", ({ key }) => {
	if (key === "url" || key === "secret" || key === "allowWrite") {
		if (key === "allowWrite") writeEnabled = false;
		void restartConnection();
	}
});

for (const event of SESSION_EVENTS) {
	kettu.on(event, () => void queueChanged());
}

void restartConnection();
