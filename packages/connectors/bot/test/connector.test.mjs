import assert from "node:assert/strict";
import test from "node:test";
import {
	OFFICIAL_ADAPTERS,
	ReplayGuard,
	SahayiBotConnector,
	bindingKey,
	callSahayiCompletion,
	createKoishiApp,
	startKoishiBot,
	isHighRiskRequest,
	sanitizeGroupSummary,
	sessionKey,
} from "../src/index.mjs";

function response(text, status = 200, contentType = "application/json") {
	return new Response(text, {
		status,
		headers: { "content-type": contentType },
	});
}

function fakeSahayiFetch(reply = "默认回复") {
	const calls = [];
	const fetcher = async (url, options) => {
		calls.push({ url: String(url), options });
		if (String(url).endsWith("/api/user/me")) {
			const token = options?.headers?.Authorization;
			const userId = token === "Bearer fake-token-2" ? "s-2" : "s-1";
			return response(JSON.stringify({ user: { id: userId } }));
		}
		const sse = [
			`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
			"",
			"data: [DONE]",
			"",
		].join("\n");
		return response(sse, 200, "text/event-stream");
	};
	return { calls, fetcher };
}

function dm(overrides = {}) {
	return {
		type: "message",
		platform: "telegram",
		selfId: "bot-1",
		userId: "user-1",
		channelId: "user-1",
		messageId: crypto.randomUUID(),
		timestamp: Date.now(),
		isDirect: true,
		content: "你好",
		...overrides,
	};
}

test("official adapter metadata covers QQ, official WeChat, WeCom, Feishu and Telegram", () => {
	assert.deepEqual(Object.keys(OFFICIAL_ADAPTERS), [
		"qq",
		"wechat",
		"wecom",
		"feishu",
		"telegram",
	]);
	assert.equal(OFFICIAL_ADAPTERS.qq.platform, "qq");
	assert.equal(OFFICIAL_ADAPTERS.qq.package, "@koishijs/plugin-adapter-qq");
	assert.equal(OFFICIAL_ADAPTERS.wechat.platform, "wechat-official");
	assert.equal(
		OFFICIAL_ADAPTERS.wechat.package,
		"@koishijs/plugin-adapter-wechat-official",
	);
	assert.equal(OFFICIAL_ADAPTERS.wecom.platform, "wecom");
	assert.equal(
		OFFICIAL_ADAPTERS.wecom.package,
		"@koishijs/plugin-adapter-wecom",
	);
	assert.equal(OFFICIAL_ADAPTERS.feishu.platform, "feishu");
	assert.equal(
		OFFICIAL_ADAPTERS.feishu.package,
		"@koishijs/plugin-adapter-lark",
	);
	assert.equal(OFFICIAL_ADAPTERS.telegram.platform, "telegram");
	assert.equal(
		OFFICIAL_ADAPTERS.telegram.package,
		"@koishijs/plugin-adapter-telegram",
	);
});

test("binding keys include platform, bot account, and external user", () => {
	assert.equal(bindingKey("telegram", "bot-1", "u-1"), "telegram:bot-1:u-1");
	assert.equal(sessionKey(dm()), "telegram:bot-1:user-1:user-1");
});

test("unbound user is refused before Sahayi is contacted", async () => {
	const fake = fakeSahayiFetch();
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
	});
	const reply = await connector.handleSession(dm());
	assert.match(reply, /尚未绑定/);
	assert.equal(fake.calls.length, 0);
});

test("bound DM uses account validation and no-tools SSE, with isolated history", async () => {
	const fake = fakeSahayiFetch("私聊结果");
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
	});
	connector.setBinding({
		platform: "telegram",
		botAccountId: "bot-1",
		externalUserId: "user-1",
		sahayiUserId: "s-1",
		token: "fake-token",
	});
	connector.setBinding({
		platform: "telegram",
		botAccountId: "bot-1",
		externalUserId: "user-2",
		sahayiUserId: "s-2",
		token: "fake-token-2",
	});

	const first = dm({ content: "第一条", messageId: "message-1" });
	assert.equal(await connector.handleSession(first), "私聊结果");
	const second = dm({ content: "第二条", messageId: "message-2" });
	assert.equal(await connector.handleSession(second), "私聊结果");
	const other = dm({
		userId: "user-2",
		channelId: "user-2",
		content: "另一个用户",
		messageId: "message-3",
	});
	assert.equal(await connector.handleSession(other), "私聊结果");

	const completionCalls = fake.calls.filter((call) =>
		call.url.endsWith("/v1/chat/completions"),
	);
	assert.equal(completionCalls.length, 3);
	const body1 = JSON.parse(completionCalls[0].options.body);
	const body2 = JSON.parse(completionCalls[1].options.body);
	const body3 = JSON.parse(completionCalls[2].options.body);
	assert.equal(body1.stream, true);
	assert.equal("tools" in body1, false);
	assert.equal("tool_permission" in body1, false);
	assert.equal(
		body2.messages.some((message) => message.content === "第一条"),
		true,
	);
	assert.equal(
		body3.messages.some((message) => message.content === "第一条"),
		false,
	);
	assert.equal(
		completionCalls[0].options.headers.Authorization,
		"Bearer fake-token",
	);
	assert.equal(
		completionCalls[2].options.headers.Authorization,
		"Bearer fake-token-2",
	);
});

test("group replies are short, redacted summaries and never expose code, URLs, or secrets", async () => {
	const fake = fakeSahayiFetch(
		"```js\nconsole.log('x')\n``` secret=abc123 https://private.example/path",
	);
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
		maxGroupReplyChars: 80,
	});
	connector.setBinding({
		platform: "feishu",
		botAccountId: "app-1",
		externalUserId: "open-user",
		sahayiUserId: "s-1",
		token: "fake-token",
	});
	const reply = await connector.handleSession(
		dm({
			platform: "feishu",
			selfId: "app-1",
			userId: "open-user",
			channelId: "chat-1",
			isDirect: false,
			content: "进展如何？",
			messageId: "group-1",
		}),
	);
	assert.doesNotMatch(reply, /console|private\.example|secret=abc123/u);
	assert.match(reply, /已隐藏/);
	assert.ok(reply.length <= 80);
});

test("high-risk requests never call Sahayi and only private bound sessions receive approval link", async () => {
	const fake = fakeSahayiFetch();
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
	});
	connector.setBinding({
		platform: "telegram",
		botAccountId: "bot-1",
		externalUserId: "user-1",
		sahayiUserId: "s-1",
		token: "fake-token",
		approvalUrl: "https://sahayi.example/approvals/telegram-user-1",
	});
	const privateReply = await connector.handleSession(
		dm({ content: "请删除生产项目", messageId: "risk-1" }),
	);
	assert.match(privateReply, /审批页/);
	assert.match(privateReply, /sahayi\.example/);
	const groupReply = await connector.handleSession(
		dm({ isDirect: false, content: "请删除生产项目", messageId: "risk-2" }),
	);
	assert.match(groupReply, /已拦截/);
	assert.equal(fake.calls.length, 0);
	assert.equal(isHighRiskRequest("execute shell command"), true);
});

test("duplicate messages are rejected by replay guard", async () => {
	let now = 1_000_000;
	const guard = new ReplayGuard({ maxAgeMs: 1000, now: () => now });
	const session = dm({ timestamp: now, messageId: "same-message" });
	assert.equal(guard.accept(session), true);
	assert.equal(guard.accept(session), false);
	now += 500;
	assert.equal(
		guard.accept({ ...session, timestamp: now, messageId: "next-message" }),
		true,
	);
	now += 1001;
	assert.equal(guard.accept(session), false);
});

test("group summary redaction is deterministic and truncates", () => {
	assert.equal(
		sanitizeGroupSummary("```secret``` token: abc123 https://example.test", 30),
		"[代码内容已隐藏] [敏感值已隐藏] [链接已隐藏]",
	);
	assert.equal(
		sanitizeGroupSummary("", 30),
		"已处理请求，但群聊不返回敏感内容。",
	);
});

test("Sahayi completion validates account before posting an SSE request", async () => {
	const fake = fakeSahayiFetch("SSE reply");
	const reply = await callSahayiCompletion({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		token: "fake-token",
		messages: [{ role: "user", content: "hello" }],
		fetcher: fake.fetcher,
	});
	assert.equal(reply, "SSE reply");
	assert.deepEqual(
		fake.calls.map((call) => new URL(call.url).pathname),
		["/api/user/me", "/v1/chat/completions"],
	);
});

test("binding token cannot impersonate a different Sahayi user", async () => {
	const fake = fakeSahayiFetch();
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
	});
	connector.setBinding({
		platform: "telegram",
		botAccountId: "bot-1",
		externalUserId: "user-1",
		sahayiUserId: "not-s-1",
		token: "fake-token",
	});
	const reply = await connector.handleSession(
		dm({ content: "不会发送", messageId: "identity-mismatch" }),
	);
	assert.equal(reply, "Sahayi 暂时不可用，请稍后重试。");
	assert.equal(
		fake.calls.filter((call) => call.url.endsWith("/v1/chat/completions"))
			.length,
		0,
	);
});

test("Koishi app can be built offline without real provider credentials", () => {
	const fake = fakeSahayiFetch();
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
		fetcher: fake.fetcher,
	});
	const app = createKoishiApp({ connector, providers: {}, port: 0 });
	assert.equal(app.bots.length, 0);
	assert.equal(Boolean(app.server), true);
	assert.equal(Boolean(app.http), true);
	app.scope.dispose();
});

test("startKoishiBot starts the lifecycle and stops it without provider credentials", async () => {
	const connector = new SahayiBotConnector({
		apiBaseUrl: "http://localhost:8787",
		model: "test-model",
	});
	const started = await startKoishiBot({ connector, providers: {}, port: 0 });
	assert.equal(started.app.lifecycle.isActive, true);
	await started.stop();
	assert.equal(started.app.lifecycle.isActive, false);
});
