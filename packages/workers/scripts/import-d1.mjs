import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { schemaStatements } from "./pg-schema.mjs";

const omit = new Set(
	"schema_migrations d1_migrations refresh_tokens verification_codes qr_code_logins remote_devices remote_pairings remote_recent_sessions workspace_config_heads workspace_config_versions gateway_claims".split(
		" ",
	),
);
const help = `pnpm --filter workers db:import:d1 <snapshot.sqlite>
先冻结源端写入与定时任务，从受控 Worker D1 导出完整 SQL 快照，用 sqlite3 snapshot.sqlite ".read export.sql" 恢复到全新的离线文件，再设置 DATABASE_URL 指向空 PostgreSQL。导入器仅以只读方式打开快照，使用同一事务建表和复制数据。相同快照重跑可安全跳过。
用密钥管理器将源端 ENCRYPTION_KEY 原样配置到目标端，保留渠道密文与 API Key 哈希。为目标端重新生成 JWT_SECRET 并强制重新登录。设备必须重新配对并重新发布绑定原设备的工作区配置。认证临时凭证、配对状态与设备书签不会复制。将 R2 对象另行复制到目标存储并核对文件 URL。导出包含账户哈希、配置与消息，请限制文件权限并按备份策略保管。`;
const targets = {
	user_id: "users",
	owner_id: "users",
	group_id: "groups",
	channel_id: "channels",
	api_key_id: "api_keys",
	plan_id: "plans",
	team_id: "agent_teams",
	memory_id: "memories",
	conversation_id: "conversations",
	workspace_id: "workspaces",
	subscription_id: "subscriptions",
	receipt_id: "billing_receipts",
};
const ident = (name) => '"' + name.replaceAll('"', '""') + '"';
const skipped = (name) =>
	omit.has(name) || name.startsWith("sqlite_") || name.startsWith("_cf_");

export async function importSnapshot(file, url) {
	if (!url) throw new Error("缺少 DATABASE_URL");
	if (existsSync(`${file}-wal`) || existsSync(`${file}-journal`))
		throw new Error("请先关闭离线恢复数据库并生成单文件快照");
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	const digest = hash.digest("hex");
	const db = new DatabaseSync(file, { readOnly: true });
	const sql = postgres(url, { max: 1 });
	try {
		db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
		const source = db
			.prepare("SELECT name FROM sqlite_schema WHERE type='table'")
			.all()
			.map((r) => r.name)
			.filter((n) => !skipped(n));
		const expected = new Set();
		const schema = [];
		for await (const { text } of schemaStatements({ seed: false })) {
			schema.push(text);
			const name = text.match(/^CREATE TABLE IF NOT EXISTS (\w+)/i)?.[1];
			if (name && !skipped(name)) expected.add(name);
		}
		for (const name of source)
			if (!expected.has(name)) throw new Error(`快照包含未知业务表 ${name}`);
		for (const name of expected)
			if (!source.includes(name))
				throw new Error(`快照缺少 ${name}，请在导出前应用当前迁移`);
		return await sql.begin(async (tx) => {
			await tx`SET LOCAL search_path TO public`;
			await tx`SELECT pg_advisory_xact_lock(1677712340)`;
			const tables =
				await tx`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`;
			if (tables.some((r) => r.table_name === "sahayi_import_receipt")) {
				const receipt = await tx`SELECT digest FROM sahayi_import_receipt`;
				if (receipt.length === 1 && receipt[0].digest === digest)
					return { alreadyImported: true };
			}
			if (tables.length)
				throw new Error("目标 public 必须为空，请指定全新数据库");
			for (const text of schema) await tx.unsafe(text);
			const refs = [];
			const counts = {};
			for (const table of expected) {
				const columns = db
					.prepare(`PRAGMA table_info(${ident(table)})`)
					.all()
					.map((r) => r.name);
				const dest = (
					await tx`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=${table}`
				).map((r) => r.column_name);
				if (
					columns.length !== dest.length ||
					columns.some((c) => !dest.includes(c))
				)
					throw new Error(`表结构不一致 ${table}`);
				const statement = db.prepare(`SELECT * FROM ${ident(table)}`);
				statement.setReadBigInts(true);
				let count = 0;
				let batch = [];
				const flush = async () => {
					if (batch.length)
						await tx`INSERT INTO ${tx(table)} ${tx(batch, ...columns)}`;
					batch = [];
				};
				for (const row of statement.iterate()) {
					for (const col of columns)
						if (typeof row[col] === "bigint") row[col] = row[col].toString();
					batch.push(row);
					count++;
					if (batch.length === 200) await flush();
				}
				await flush();
				counts[table] = count;
				for (const col of columns)
					if (targets[col]) refs.push([table, col, targets[col]]);
			}
			refs.push(["billing_receipts", "id", "usage_logs"]);
			for (const [table, col, target] of refs) {
				const crossOwner = [
					"messages.conversation_id",
					"usage_logs.api_key_id",
					"agent_runs.team_id",
					"memory_versions.memory_id",
					"billing_receipts.id",
				].includes(`${table}.${col}`);
				const rows = await tx.unsafe(
					`SELECT 1 FROM ${ident(table)} c WHERE c.${ident(col)} IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ${ident(target)} p WHERE p.id=c.${ident(col)}${crossOwner ? " AND p.user_id=c.user_id" : ""}) LIMIT 1`,
				);
				if (rows.length)
					throw new Error(`引用无效 ${table}.${col} → ${target}`);
			}
			const missingLedger =
				await tx`SELECT 1 FROM ledger_entries l WHERE reference_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM usage_logs u WHERE u.id=l.reference_id AND u.user_id=l.user_id) AND NOT EXISTS(SELECT 1 FROM subscriptions s WHERE s.id=l.reference_id AND s.user_id=l.user_id) AND NOT EXISTS(SELECT 1 FROM payment_orders o WHERE o.id=l.reference_id AND o.user_id=l.user_id) AND NOT EXISTS(SELECT 1 FROM redeem_codes r WHERE r.id=l.reference_id) LIMIT 1`;
			if (missingLedger.length)
				throw new Error("引用无效 ledger_entries.reference_id");
			await tx`CREATE TABLE sahayi_import_receipt (digest text PRIMARY KEY, imported_at timestamptz NOT NULL DEFAULT now())`;
			await tx`INSERT INTO sahayi_import_receipt(digest) VALUES (${digest})`;
			return { alreadyImported: false, counts };
		});
	} finally {
		db.close();
		await sql.end();
	}
}
if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const file = process.argv[2];
	if (!file || file === "--help") {
		console.log(help);
		process.exitCode = file ? 0 : 1;
	} else
		try {
			console.log(
				JSON.stringify(await importSnapshot(file, process.env.DATABASE_URL)),
			);
		} catch (e) {
			console.error(e.code ? `导入失败 (${e.code})` : e.message);
			process.exitCode = 1;
		}
}
