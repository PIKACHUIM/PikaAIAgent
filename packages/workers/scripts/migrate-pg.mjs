/**
 * PostgreSQL 迁移脚本：把 migrations/*.sql（SQLite 方言）转换为 PostgreSQL 并执行
 * 用法：DATABASE_URL=postgres://... node scripts/migrate-pg.mjs
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
	console.error("缺少 DATABASE_URL");
	process.exit(1);
}

const dir = join(process.cwd(), "migrations");
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();

const sql = postgres(url, { max: 1 });

function translate(source) {
	return source
		.replace(/INSERT OR IGNORE INTO/gi, "INSERT INTO")
		.replace(/INSERT OR REPLACE INTO/gi, "INSERT INTO")
		.replace(/\bINTEGER\b/gi, "BIGINT")
		.replace(/\bREAL\b/gi, "DOUBLE PRECISION")
		.replace(/\bADD COLUMN (?!IF NOT EXISTS\b)/gi, "ADD COLUMN IF NOT EXISTS ");
}

for (const file of files) {
	const raw = await readFile(join(dir, file), "utf8");
	const statements = translate(raw.replace(/^\s*--[^\r\n]*/gm, ""))
		.split(/;\s*(?:\r?\n|$)/)
		.map((s) => s.trim())
		.filter(Boolean);

	console.log(`[migrate] ${file} (${statements.length} statements)`);
	for (const statement of statements) {
		const text = /^INSERT\s/i.test(statement) && !/ON CONFLICT/i.test(statement)
			? `${statement} ON CONFLICT DO NOTHING`
			: statement;
		try {
			await sql.unsafe(text);
		} catch (err) {
			console.error(`[migrate] 失败: ${statement.slice(0, 120)}`);
			throw err;
		}
	}
}

await sql.end();
console.log("[migrate] 完成");
