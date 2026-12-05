/**
 * Kysely 数据库连接（D1 SQLite / PostgreSQL 双驱动）
 */

import { Kysely, type Dialect } from "kysely";
import { D1Dialect } from "kysely-d1";
import { PostgresJSDialect } from "kysely-postgres-js";
import postgres from "postgres";
import type { AppEnv } from "../env";
import type { Database } from "./types";

let dbInstance: Kysely<Database> | null = null;
let cachedPool: ReturnType<typeof postgres> | null = null;

// The shared schema and JSON contract use JS numbers for SQLite INTEGER / PG BIGINT.
export function parsePgInt8(text: string): number {
	const value = Number(text);
	if (!Number.isSafeInteger(value)) throw new RangeError("PostgreSQL BIGINT exceeds the safe integer range");
	return value;
}

function buildDialect(env: AppEnv): Dialect {
	const driver = (env.STORAGE_DRIVER ?? "d1").toLowerCase();

	if (driver === "postgres") {
		const connectionString =
			env.DATABASE_URL ?? env.HYPERDRIVE?.connectionString ?? "";
		if (!connectionString) {
			throw new Error(
				"[DB] STORAGE_DRIVER=postgres 但未配置 DATABASE_URL 或 HYPERDRIVE",
			);
		}
		if (!cachedPool) {
			cachedPool = postgres(connectionString, {
				max: 5,
				types: { int8: { to: 20, from: [20], serialize: String, parse: parsePgInt8 } },
				// postgres.js 3.4.5 needs the initial type query to wake cold reserve() calls.
				fetch_types: true,
			});
		}
		return new PostgresJSDialect({ postgres: cachedPool });
	}

	if (!env.DB) {
		throw new Error("[DB] 未绑定 D1 数据库（binding: DB）");
	}
	return new D1Dialect({ database: env.DB });
}

export function getDb(env: AppEnv): Kysely<Database> {
	if (dbInstance) return dbInstance;
	dbInstance = new Kysely<Database>({
		dialect: buildDialect(env),
		log(event) {
			if (event.level === "error") {
				console.error("[DB]", event.error);
			}
		},
	});
	return dbInstance;
}

export type { Database } from "./types";
