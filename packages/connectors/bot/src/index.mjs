import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createParser } from "eventsource-parser";

const require = createRequire(import.meta.url);

export const OFFICIAL_ADAPTERS = Object.freeze({
	qq: Object.freeze({
		platform: "qq",
		package: "@koishijs/plugin-adapter-qq",
		mode: "QQ 官方开放平台（群、频道和私聊；websocket 或 webhook）",
		credentials: ["id", "secret", "type"],
	}),
	wechat: Object.freeze({
		platform: "wechat-official",
		package: "@koishijs/plugin-adapter-wechat-official",
		mode: "微信公众号（官方公众平台；公网 HTTPS webhook）",
		credentials: ["account", "appid", "secret", "token", "aesKey"],
	}),
	wecom: Object.freeze({
		platform: "wecom",
		package: "@koishijs/plugin-adapter-wecom",
		mode: "企业微信自建应用（公网 HTTPS webhook）",
		credentials: ["corpId", "agentId", "secret", "token", "aesKey"],
	}),
	feishu: Object.freeze({
		platform: "feishu",
		package: "@koishijs/plugin-adapter-lark",
		mode: "飞书/Lark 企业自建应用（事件订阅 webhook 或 websocket）",
		credentials: ["appId", "appSecret"],
	}),
	telegram: Object.freeze({
		platform: "telegram",
		package: "@koishijs/plugin-adapter-telegram",
		mode: "Telegram Bot API（polling 或公网 HTTPS webhook）",
		credentials: ["token"],
	}),
});

const HIGH_RISK_PATTERN =
	/(?:执行|运行|删除|清空|覆盖|发布|部署|下线|停机|重置|转账|支付|密钥|令牌|token|secret|password|凭证|shell|命令(?:行)?|sudo|rm\s+-rf|git\s+push|授权|生产环境)/iu;
const SECRET_PATTERN =
	/(?:sk-[a-z0-9_-]{8,}|(?:api[_ -]?key|token|secret|password|凭证|密钥)\s*[:=：]\s*[^\s,，;；]+)/giu;
const CODE_FENCE_PATTERN = /```[\s\S]*?```/gu;
const URL_PATTERN = /https?:\/\/[^\s)\]}]+/giu;

export function bindingKey(platform, botAccountId, externalUserId) {
	return [platform, botAccountId, externalUserId]
		.map((v) => String(v ?? ""))
		.join(":");
}

export function sessionKey(session) {
	return `${bindingKey(session.platform, session.selfId, session.userId)}:${session.channelId ?? session.userId}`;
}

export function isHighRiskRequest(text) {
	return HIGH_RISK_PATTERN.test(String(text ?? ""));
}

export function sanitizeGroupSummary(text, maxChars = 240) {
	let summary = String(text ?? "")
		.replace(CODE_FENCE_PATTERN, "[代码内容已隐藏]")
		.replace(SECRET_PATTERN, "[敏感值已隐藏]")
		.replace(URL_PATTERN, "[链接已隐藏]")
		.replace(/\s+/gu, " ")
		.trim();
	if (summary.length > maxChars) summary = `${summary.slice(0, maxChars - 1)}…`;
	return summary || "已处理请求，但群聊不返回敏感内容。";
}

export class ReplayGuard {
	#seen = new Map();
	#maxAgeMs;
	#now;

	constructor({ maxAgeMs = 10 * 60_000, now = () => Date.now() } = {}) {
		this.#maxAgeMs = maxAgeMs;
		this.#now = now;
	}

	accept(session) {
		const timestamp = Number(session.timestamp);
		const now = this.#now();
		if (Number.isFinite(timestamp)) {
			const age = now - timestamp;
			if (age > this.#maxAgeMs || age < -60_000) return false;
		}
		if (!session.messageId) return true;
		const key = `${session.platform}:${session.selfId}:${session.messageId}`;
		const previous = this.#seen.get(key);
		if (previous && now - previous <= this.#maxAgeMs) return false;
		this.#seen.set(key, now);
		for (const [seenKey, seenAt] of this.#seen) {
			if (now - seenAt > this.#maxAgeMs) this.#seen.delete(seenKey);
		}
		return true;
	}
}

function normalizeApiBaseUrl(url) {
	const normalized = new URL(url);
	if (
		normalized.protocol !== "https:" &&
		normalized.hostname !== "localhost" &&
		normalized.hostname !== "127.0.0.1"
	) {
		throw new Error("apiBaseUrl 必须使用 HTTPS（本地测试可使用 localhost）");
	}
	return normalized.toString().replace(/\/$/u, "");
}

async function assertSahayiAccount({
	fetcher,
	apiBaseUrl,
	token,
	expectedUserId,
	signal,
}) {
	const response = await fetcher(`${apiBaseUrl}/api/user/me`, {
		method: "GET",
		headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
		signal,
	});
	if (!response.ok)
		throw new Error(`Sahayi 账号校验失败（HTTP ${response.status}）`);
	if (expectedUserId) {
		const data = await response
			.clone()
			.json()
			.catch(() => ({}));
		if (data?.user?.id !== expectedUserId)
			throw new Error("Sahayi 绑定用户与凭证身份不一致");
	}
	return response;
}

async function readSseText(response) {
	if (!response.body) throw new Error("Sahayi 未返回 SSE 流");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let result = "";
	let streamError;
	const parser = createParser({
		onError(error) {
			streamError = error;
		},
		onEvent(event) {
			if (event.data === "[DONE]") return;
			try {
				const payload = JSON.parse(event.data);
				const delta = payload.choices?.[0]?.delta?.content;
				if (typeof delta === "string") result += delta;
			} catch {
				streamError = new Error("Sahayi SSE 数据无效");
			}
		},
	});
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			parser.feed(decoder.decode(value, { stream: true }));
		}
		parser.feed(decoder.decode());
		parser.reset({ consume: true });
	} finally {
		reader.releaseLock();
	}
	if (streamError) throw streamError;
	return result.trim();
}

export async function callSahayiCompletion({
	fetcher = fetch,
	apiBaseUrl,
	token,
	expectedUserId,
	model,
	messages,
	signal,
}) {
	if (!token) throw new Error("缺少 Sahayi API 凭证");
	await assertSahayiAccount({
		fetcher,
		apiBaseUrl,
		token,
		expectedUserId,
		signal,
	});
	const response = await fetcher(`${apiBaseUrl}/v1/chat/completions`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "text/event-stream",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			model,
			messages,
			stream: true,
			// 不传 tools/tool_permission：外部渠道永远不执行命令或工具。
		}),
		signal,
	});
	if (!response.ok)
		throw new Error(`Sahayi 对话失败（HTTP ${response.status}）`);
	return readSseText(response);
}

function getBinding(bindings, session) {
	if (!session.platform || !session.selfId || !session.userId) return undefined;
	return bindings.get(
		bindingKey(session.platform, session.selfId, session.userId),
	);
}

export class SahayiBotConnector {
	#fetcher;
	#apiBaseUrl;
	#model;
	#bindings;
	#history = new Map();
	#historyLimit;
	#maxGroupReplyChars;
	#replayGuard;

	constructor({
		apiBaseUrl,
		model,
		bindings = {},
		fetcher = fetch,
		historyLimit = 12,
		maxGroupReplyChars = 240,
		replayGuard = new ReplayGuard(),
	} = {}) {
		if (!apiBaseUrl) throw new Error("缺少 apiBaseUrl");
		if (!model) throw new Error("缺少 model");
		this.#apiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);
		this.#model = model;
		this.#fetcher = fetcher;
		this.#historyLimit = Math.max(2, historyLimit);
		this.#maxGroupReplyChars = maxGroupReplyChars;
		this.#replayGuard = replayGuard;
		this.#bindings = new Map();
		for (const [key, binding] of Object.entries(bindings))
			this.#bindings.set(key, { ...binding });
	}

	setBinding({
		platform,
		botAccountId,
		externalUserId,
		sahayiUserId,
		token,
		approvalUrl,
	}) {
		if (
			!platform ||
			!botAccountId ||
			!externalUserId ||
			!sahayiUserId ||
			!token
		) {
			throw new Error(
				"绑定必须包含平台、机器人账号、外部用户、Sahayi 用户和凭证",
			);
		}
		const key = bindingKey(platform, botAccountId, externalUserId);
		this.#bindings.set(key, { sahayiUserId, token, approvalUrl });
		return key;
	}

	revokeBinding({ platform, botAccountId, externalUserId }) {
		return this.#bindings.delete(
			bindingKey(platform, botAccountId, externalUserId),
		);
	}

	clearHistory(session) {
		this.#history.delete(sessionKey(session));
	}

	async handleSession(session, { signal } = {}) {
		if (session?.type !== "message" || typeof session.content !== "string")
			return undefined;
		if (!this.#replayGuard.accept(session)) return undefined;
		const binding = getBinding(this.#bindings, session);
		if (!binding)
			return "此渠道用户尚未绑定 Sahayi，拒绝处理请求。请先完成账号绑定。";
		if (isHighRiskRequest(session.content)) {
			if (!session.isDirect)
				return "高风险操作已拦截，请在私聊或已绑定平台审批页处理。";
			return binding.approvalUrl
				? `检测到高风险操作，已拦截自动执行。请打开已绑定审批页：${binding.approvalUrl}`
				: "检测到高风险操作，已拦截自动执行。请先配置该绑定的审批页。";
		}
		const key = sessionKey(session);
		const history = this.#history.get(key) ?? [];
		const messages = [
			{
				role: "system",
				content: session.isDirect
					? "你是 Sahayi 的渠道助手。只回答当前绑定用户可见的信息；不要执行命令、调用工具或声称已执行操作。高风险操作必须引导用户回到审批页。"
					: "你是 Sahayi 的群聊助手。只返回脱敏、短摘要；不要输出代码、密钥、凭证、完整会话内容或个人隐私；不要执行命令或调用工具。",
			},
			...history,
			{ role: "user", content: session.content.trim() },
		];
		try {
			const reply = await callSahayiCompletion({
				fetcher: this.#fetcher,
				apiBaseUrl: this.#apiBaseUrl,
				token: binding.token,
				expectedUserId: binding.sahayiUserId,
				model: this.#model,
				messages,
				signal,
			});
			const safeReply = session.isDirect
				? reply
				: sanitizeGroupSummary(reply, this.#maxGroupReplyChars);
			const nextHistory = [
				...history,
				{ role: "user", content: session.content.trim() },
				{ role: "assistant", content: safeReply },
			].slice(-this.#historyLimit);
			this.#history.set(key, nextHistory);
			return safeReply || "Sahayi 未返回可显示内容。";
		} catch {
			return "Sahayi 暂时不可用，请稍后重试。";
		}
	}
}

export function createKoishiApp({
	connector,
	providers = {},
	host = "127.0.0.1",
	port = 5140,
	selfUrl,
	logLevel = 2,
} = {}) {
	if (!(connector instanceof SahayiBotConnector))
		throw new Error("connector 必须是 SahayiBotConnector");
	const { App, Logger } = require("koishi");
	const app = new App({ prefix: [] });
	Logger.targets.forEach((target) => {
		target.levels = { base: logLevel };
	});
	// Official adapters inject http, while webhook adapters also inject server.
	// Register both explicitly: Koishi's built-in service is not auto-started by import.
	const http = require("@koishijs/plugin-http").default;
	const server = require("@koishijs/plugin-server").default;
	app.plugin(http);
	app.plugin(server, { host, port, ...(selfUrl ? { selfUrl } : {}) });
	for (const [name, config] of Object.entries(providers)) {
		if (!config || !OFFICIAL_ADAPTERS[name])
			throw new Error(`未支持的官方渠道：${name}`);
		const plugin = require(OFFICIAL_ADAPTERS[name].package).default;
		app.plugin(plugin, config);
	}
	app.middleware(async (session, next) => {
		if (session.type !== "message" || typeof session.content !== "string")
			return next();
		const reply = await connector.handleSession(session);
		return reply === undefined ? next() : reply;
	});
	return app;
}

export async function startKoishiBot(options) {
	const app = createKoishiApp(options);
	app.scope.start();
	await app.lifecycle.start();
	return {
		app,
		stop: async () => {
			await app.lifecycle.stop();
			app.scope.dispose();
		},
	};
}

// `npm start` is a safe local smoke entry: no providers, credentials, or payload logging.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const started = await startKoishiBot({
		connector: new SahayiBotConnector({
			apiBaseUrl: process.env.SAHAYI_API_BASE_URL ?? "http://localhost:8787",
			model: process.env.SAHAYI_MODEL ?? "local-smoke",
		}),
		host: "127.0.0.1",
		port: Number(process.env.PORT ?? 5140),
		providers: {},
	});
	process.stdout.write(`Koishi local smoke server listening on ${started.app.server.config.port}\n`);
	const stop = async () => {
		await started.stop();
		process.exit(0);
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
}
