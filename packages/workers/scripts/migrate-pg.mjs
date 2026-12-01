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
		.replace(/CURRENT_TIMESTAMP/gi, "CURRENT_TIMESTAMP");
}

for (const file of files) {
	const raw = await readFile(join(dir, file), "utf8");
	const statements = translate(raw)
		.split(/;\s*(?:\r?\n|$)/)
		.map((s) => s.trim())
		.filter((s) => s && !s.startsWith("--"));

	console.log(`[migrate] ${file} (${statements.length} statements)`);
	for (const statement of statements) {
		const isIgnore = /ON CONFLICT/i.test(statement);
		const text = isIgnore ? statement : `${statement} ON CONFLICT DO NOTHING`;
		try {
			await sql.unsafe(text);
		} catch (err) {
			// 建表语句不需要 ON CONFLICT，失败时回退原语句
			if (/ON CONFLICT/i.test(text) && !/INSERT/i.test(statement)) {
				try {
					await sql.unsafe(statement);
					continue;
				} catch {
					/* fallthrough */
				}
			}
			console.error(`[migrate] 失败: ${statement.slice(0, 120)}`);
			throw err;
		}
	}
}

await sql.end();
console.log("[migrate] 完成");
