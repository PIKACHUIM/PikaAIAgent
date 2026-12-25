import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import postgres from "postgres";
import { importSnapshot } from "./import-d1.mjs";
const url = process.env.SAHAYI_TEST_DATABASE_URL;
const u = new URL(url);
assert.ok(
	["localhost", "127.0.0.1"].includes(u.hostname) &&
		/^\/sahayi_(?:import|billing)_test_\w+$/.test(u.pathname),
);
const dir = await mkdtemp(join(tmpdir(), "sahayi-import-"));
const file = join(dir, "source.sqlite");
const sql = postgres(url, { max: 1 });
try {
	assert.equal(
		(
			await sql`SELECT count(*) FROM information_schema.tables WHERE table_schema='public'`
		)[0].count,
		"0",
	);
	const db = new DatabaseSync(file);
	const key = randomBytes(32),
		iv = randomBytes(12),
		cipher = createCipheriv("aes-256-gcm", key, iv);
	const encrypted = `v1:${iv.toString("hex")}:${Buffer.concat([cipher.update("fixture-channel-key"), cipher.final(), cipher.getAuthTag()]).toString("hex")}`;
	try {
		const migrations = new URL("../migrations/", import.meta.url);
		for (const name of (await readdir(migrations))
			.filter((f) => f.endsWith(".sql"))
			.sort())
			db.exec(await readFile(new URL(name, migrations), "utf8"));
		db.exec(`INSERT INTO users(id,email,username,password,group_id,balance_micros,created_at,updated_at) VALUES('u','test@example.invalid','test','fixture-hash','default',9007199254740993,'t','t');
   INSERT INTO conversations(id,user_id,title,starred,created_at,updated_at) VALUES('conv','u','对话',0,'t','t');
   INSERT INTO messages(id,user_id,conversation_id,role,message,created_at,updated_at) VALUES('msg','u','orphan','user','test','t','t');
   INSERT INTO models VALUES('m','fixture-model','Fixture','{}','ch',1,1,0,1,'t','t');
   INSERT INTO usage_logs(id,user_id,model,channel_id,request_tokens,response_tokens,cost_micros,created_at) VALUES('log','u','fixture-model','ch',1,2,3,'t');
   INSERT INTO ledger_entries(id,user_id,entry_type,amount_micros,balance_before_micros,balance_after_micros,reference_id,created_at) VALUES('led','u','usage',-3,100,97,'log','t');
   UPDATE settings SET value='0' WHERE key='registration_enabled';
   INSERT INTO refresh_tokens VALUES('old','u','fixture-token','2099',NULL,'t','t');
   INSERT INTO remote_pairings VALUES('u','fixture-code','2099');`);
		db.prepare(
			"INSERT INTO channels(id,name,type,base_url,api_key_encrypted,supported_models,created_at,updated_at) VALUES('ch','channel','openai','https://fixture.invalid',?,'[]','t','t')",
		).run(encrypted);
	} finally {
		db.close();
	}
	await assert.rejects(importSnapshot(file, url), /messages\.conversation_id/);
	assert.equal(
		(
			await sql`SELECT count(*) FROM information_schema.tables WHERE table_schema='public'`
		)[0].count,
		"0",
	);
	const repaired = new DatabaseSync(file);
	repaired.exec("UPDATE messages SET conversation_id='conv'");
	repaired.close();
	assert.equal((await importSnapshot(file, url)).alreadyImported, false);
	const [result] =
		await sql`SELECT m.id AS model,c.api_key_encrypted,l.id AS ledger,g.id AS usage,u.id AS account,u.password,u.balance_micros FROM models m JOIN channels c ON c.id=m.channel_id JOIN usage_logs g ON g.model=m.name JOIN ledger_entries l ON l.reference_id=g.id JOIN users u ON u.id=g.user_id`;
	assert.deepEqual(
		[
			result.model,
			result.ledger,
			result.usage,
			result.account,
			result.password,
			result.balance_micros,
		],
		["m", "led", "log", "u", "fixture-hash", "9007199254740993"],
	);
	const bytes = Buffer.from(result.api_key_encrypted.split(":")[2], "hex");
	const decrypt = createDecipheriv("aes-256-gcm", key, iv);
	decrypt.setAuthTag(bytes.subarray(-16));
	assert.equal(
		Buffer.concat([
			decrypt.update(bytes.subarray(0, -16)),
			decrypt.final(),
		]).toString(),
		"fixture-channel-key",
	);
	assert.equal(
		(await sql`SELECT conversation_id FROM messages WHERE id='msg'`)[0]
			.conversation_id,
		"conv",
	);
	assert.equal(
		(await sql`SELECT value FROM settings WHERE key='registration_enabled'`)[0]
			.value,
		"0",
	);
	assert.equal(
		(
			await sql`SELECT (SELECT count(*) FROM remote_pairings)+(SELECT count(*) FROM refresh_tokens) AS n`
		)[0].n,
		"0",
	);
	assert.equal((await importSnapshot(file, url)).alreadyImported, true);
	const changed = new DatabaseSync(file);
	changed.exec(
		"UPDATE settings SET value='1' WHERE key='registration_enabled'",
	);
	changed.close();
	await assert.rejects(importSnapshot(file, url), /必须为空/);
	console.log(
		"PG import: orphan rollback to empty schema, repaired retry, ciphertext, relational IDs, int64, credentials policy, identical replay and different snapshot refusal passed",
	);
} finally {
	await sql.end();
	await rm(dir, { recursive: true, force: true });
}
