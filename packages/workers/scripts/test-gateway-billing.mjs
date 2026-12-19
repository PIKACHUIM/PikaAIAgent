// Run with Bun. Default: ephemeral Miniflare D1. PG: SAHAYI_TEST_DATABASE_URL must
// point to a newly created empty, loopback database named sahayi_billing_test_*.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import app from "../src/app.ts";
import { signAccessToken } from "../src/lib/jwt.ts";
import { getDb } from "../src/db/index.ts";
const url = process.env.SAHAYI_TEST_DATABASE_URL;
const env = {
	JWT_SECRET: "test-key-only",
	STORAGE_DRIVER: url ? "postgres" : "d1",
};
let run, close;
if (url) {
	const u = new URL(url);
	assert.ok(
		["localhost", "127.0.0.1"].includes(u.hostname) &&
			/^\/sahayi_billing_test_\w+$/.test(u.pathname),
	);
	const sql = postgres(url);
	env.DATABASE_URL = url;
	assert.equal(
		(
			await sql`select count(*) from information_schema.tables where table_schema='public'`
		)[0].count,
		"0",
	);
	run = async (q) => sql.unsafe(q);
	close = () => sql.end();
} else {
	const require = createRequire(import.meta.url);
	const { Miniflare, convertV4MiniflareOptions = (options) => options } = createRequire(require.resolve("wrangler/package.json"))(
		"miniflare",
	);
	const mf = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: "2025-06-01", modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] }));
	env.DB = await mf.getD1Database("DB");
	run = async (q) => (await env.DB.prepare(q).all()).results;
	close = () => mf.dispose();
}
try {
	for (const file of ["0001_init", "0014_billing_settlement"]) {
		const source = await readFile(
			new URL(`../migrations/${file}.sql`, import.meta.url),
			"utf8",
		);
		for (let stmt of source
			.replace(/--[^\n]*/g, "")
			.split(";")
			.map((x) => x.trim())
			.filter(Boolean)) {
			if (url) stmt = stmt.replace(/\bINTEGER\b/g, "BIGINT").replace(/INSERT OR IGNORE INTO/g, "INSERT INTO");
			await run(stmt);
		}
	}
	await run(
		"INSERT INTO users(id,email,username,password,balance_micros,created_at,updated_at) VALUES('u','x@y.z','u','x',10,'x','x')",
	);
	await run(
		"INSERT INTO subscriptions VALUES('s','u','p','2020','2099',2,'x','x')",
	);
	await run(
		"INSERT INTO channels(id,name,type,base_url,api_key_encrypted,supported_models,created_at,updated_at) VALUES('c','c','openai','https://test.invalid','plain:test','[]','x','x')",
	);
	await run(
		"INSERT INTO models VALUES('m','m','m','{}','c',1000000,1000000,NULL,1,'x','x')",
	);
	const token = await signAccessToken(env, { sub: "u", role: "user" });
	let upstreamCalls = 0,
		mode = "json";
	const originalFetch = globalThis.fetch;
	// Only the fake model origin is intercepted; Miniflare D1's local transport stays live.
	globalThis.fetch = async (input, init) => {
		if (!String(input).startsWith("https://test.invalid/"))
			return originalFetch(input, init);
		upstreamCalls++;
		const usage = { prompt_tokens: 3, completion_tokens: 3 };
		if (mode === "json") return Response.json({ choices: [], usage });
		const data = `data: ${JSON.stringify({ usage })}\n\n`;
		return new Response(data + (mode === "done" ? "data: [DONE]\n\n" : ""));
	};
	const post = async (key) =>
		app.request(
			"/v1/chat/completions",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Idempotency-Key": key,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model: "m",
					messages: [{ role: "user", content: "hello" }],
					stream: mode !== "json",
				}),
			},
			env,
		);
	const snapshot = async () =>
		Object.values(
			(
				await run(
					`SELECT (SELECT count(*) FROM usage_logs) AS logs,(SELECT count(*) FROM ledger_entries) AS ledger,(SELECT balance_micros FROM users) AS balance,(SELECT remaining_quota_micros FROM subscriptions) AS quota,(SELECT count(*) FROM billing_receipts) AS receipts,(SELECT count(*) FROM billing_allocations) AS allocations`,
				)
			)[0],
		).map(Number);
	try {
		assert.deepEqual(
			(await Promise.all([post("same"), post("same")]))
				.map((x) => x.status)
				.sort(),
			[200, 409],
		);
		assert.equal((await post("same")).status, 409);
		assert.equal(upstreamCalls, 1);
		assert.deepEqual(await snapshot(), [1, 1, 6, 0, 1, 1]);
		assert.deepEqual(
			(await Promise.all([post("race-a"), post("race-b")]))
				.map((x) => x.status)
				.sort(),
			[200, 402],
		);
		assert.deepEqual(await snapshot(), [2, 2, 0, 0, 2, 1]);
		await run("UPDATE users SET balance_micros=10");
		await run("UPDATE subscriptions SET remaining_quota_micros=2");
		const before = await snapshot();
		mode = "truncated";
		await assert.rejects((await post("stream")).text());
		assert.deepEqual(await snapshot(), before);
		mode = "done";
		assert.match(await (await post("stream")).text(), /\[DONE\]/);
		assert.deepEqual(await snapshot(), [3, 3, 6, 0, 3, 2]);
		await run("UPDATE subscriptions SET remaining_quota_micros=2");
		// Force a constraint failure at the last statement after subscription and balance updates.
		await run(
			"CREATE UNIQUE INDEX fail_ledger ON ledger_entries(user_id) WHERE notes='fault'",
		);
		await run("ALTER TABLE ledger_entries RENAME TO hidden_ledger");
		await run(
			"CREATE TABLE ledger_entries (id TEXT PRIMARY KEY,user_id TEXT,entry_type TEXT,amount_micros INTEGER CHECK(amount_micros>0),balance_before_micros INTEGER,balance_after_micros INTEGER,reference_id TEXT,notes TEXT,created_at TEXT)",
		);
		mode = "json";
		const faultBefore = await snapshot();
		assert.equal((await post("fault")).status, 500);
		assert.deepEqual(await snapshot(), faultBefore);
		await run("DROP TABLE ledger_entries");
		await run("ALTER TABLE hidden_ledger RENAME TO ledger_entries");
		assert.equal((await post("fault")).status, 200);
		assert.deepEqual(await snapshot(), [4, 4, 2, 0, 4, 3]);
		console.log(
			`${env.STORAGE_DRIVER}: gateway concurrency, retries, stream interruption and transaction rollback passed`,
		);
	} finally {
		globalThis.fetch = originalFetch;
	}
} finally {
	if (url) await getDb(env).destroy();
	await close();
}
