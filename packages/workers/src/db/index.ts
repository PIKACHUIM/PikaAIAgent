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
				fetch_types: false,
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
