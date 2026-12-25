import { CompiledQuery } from "kysely";
import { getDb } from "../db";
import type { AppEnv } from "../env";

// Marketplace SQL uses positional parameters only; user data is always bound.
export function marketDatabase(env: AppEnv) {
	const db = env.STORAGE_DRIVER?.toLowerCase() === "postgres" ? getDb(env) : null;
	function prepare(text: string) {
		let index = 0;
		const sql = text.replace(/\?/g, () => `$${++index}`);
		function bind(...args: unknown[]) {
			const query = CompiledQuery.raw(sql, args);
			const d1 = () => args.length ? env.DB.prepare(text).bind(...args) : env.DB.prepare(text);
			return {
				query, d1,
				async first<T>() { return db ? (await db.executeQuery<T>(query)).rows[0] ?? null : d1().first<T>(); },
				async all<T>() { return db ? { results: (await db.executeQuery<T>(query)).rows } : d1().all<T>(); },
				run: () => db ? db.executeQuery(query) : d1().run(),
			};
		}
		return { ...bind(), bind };
	}
	return {
		prepare,
		async batch(statements: {query: CompiledQuery; d1: () => D1PreparedStatement}[]) {
			if (!db) return env.DB.batch<{id: string}>(statements.map(statement => statement.d1()));
			return db.transaction().execute(async tx => {
				const results = [];
				for (const { query } of statements) {
					const result = await tx.executeQuery<{id: string}>(query);
					results.push({ results: result.rows, meta: { changes: Number(result.numAffectedRows ?? 0) } });
				}
				return results;
			});
		},
	};
}

export type MarketplaceEntry = {
	id: string; version: string; kind: "skill" | "rule" | "mcp" | "theme" | "plugin"; name: string;
	description: string; publisher: string; source_url: string; source_repo: string; license: string;
	permissions: string[]; metadata: Record<string, unknown>; content: string; approved: number; updated_at: string;
};
export type MarketplaceInstall = { id: string; user_id: string; entry_id: string; version: string; enabled: number; installed_at: string };

const toEntry = (row: Record<string, unknown>): MarketplaceEntry => ({
	...row, permissions: JSON.parse(String(row.permissions ?? "[]")) as string[],
	metadata: JSON.parse(String(row.metadata ?? "{}")) as Record<string, unknown>,
}) as MarketplaceEntry;

export async function listMarketplace(env: AppEnv, kind?: string): Promise<MarketplaceEntry[]> {
	const query = kind
		? marketDatabase(env).prepare("SELECT * FROM marketplace_entries WHERE approved = 1 AND kind = ? ORDER BY id, version DESC").bind(kind)
		: marketDatabase(env).prepare("SELECT * FROM marketplace_entries WHERE approved = 1 ORDER BY id, version DESC");
	const { results } = await query.all<Record<string, unknown>>();
	return results.map(toEntry);
}

export async function findMarketplaceEntry(env: AppEnv, id: string, version: string): Promise<MarketplaceEntry | null> {
	const row = await marketDatabase(env).prepare("SELECT * FROM marketplace_entries WHERE id = ? AND version = ? AND approved = 1")
		.bind(id, version).first<Record<string, unknown>>();
	return row ? toEntry(row) : null;
}

export async function listMarketplaceInstalls(env: AppEnv, userId: string): Promise<MarketplaceInstall[]> {
	const { results } = await marketDatabase(env).prepare("SELECT * FROM marketplace_installs WHERE user_id = ?").bind(userId).all<MarketplaceInstall>();
	return results;
}

export async function approveMarketplaceEntry(env: AppEnv, entry: Omit<MarketplaceEntry, "approved" | "updated_at">): Promise<void> {
	if (!/^[a-zA-Z0-9._-]{1,128}$/.test(entry.id) || !/^[a-zA-Z0-9.+_-]{1,64}$/.test(entry.version)) throw new Error("Invalid marketplace id or version");
	if (!["skill", "rule", "mcp", "theme", "plugin"].includes(entry.kind)) throw new Error("Invalid marketplace kind");
	if (!/^https:\/\//i.test(entry.source_url) || (entry.source_repo && !/^https:\/\//i.test(entry.source_repo))) throw new Error("Marketplace sources must use HTTPS");
	if (entry.permissions.some((p) => /secret|credential|token|password|filesystem|shell|exec|code/i.test(p))) throw new Error("Sensitive marketplace permission is not allowed");
	if (entry.kind === "plugin") entry.metadata = { ...entry.metadata, execution: "not_supported", note: "Declarative metadata only; code is never executed." };
	await marketDatabase(env).prepare(`INSERT INTO marketplace_entries
	(id,version,kind,name,description,publisher,source_url,source_repo,license,permissions,metadata,content,approved,updated_at)
	VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id,version) DO UPDATE SET
	kind=excluded.kind,name=excluded.name,description=excluded.description,publisher=excluded.publisher,
	source_url=excluded.source_url,source_repo=excluded.source_repo,license=excluded.license,
	permissions=excluded.permissions,metadata=excluded.metadata,content=excluded.content,approved=1,updated_at=excluded.updated_at`)
		.bind(entry.id, entry.version, entry.kind, entry.name, entry.description, entry.publisher, entry.source_url,
			entry.source_repo, entry.license, JSON.stringify(entry.permissions), JSON.stringify(entry.metadata), entry.content, new Date().toISOString())
		.run();
}
