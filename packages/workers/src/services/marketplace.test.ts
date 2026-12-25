import { describe, expect, it, vi } from "vitest";
import { approveMarketplaceEntry, findMarketplaceEntry, listMarketplace, marketDatabase } from "./marketplace";
import { getDb } from "../db";

vi.mock("../db", () => ({ getDb: vi.fn() }));

it("binds PostgreSQL parameters without D1 and propagates transaction failures", async () => {
	const executeQuery = vi.fn().mockResolvedValue({ rows: [{ id: "installed" }], numAffectedRows: 1n });
	const transaction = vi.fn(() => ({ execute: (fn: (tx: unknown) => unknown) => fn({ executeQuery }) }));
	vi.mocked(getDb).mockReturnValue({ executeQuery, transaction } as unknown as ReturnType<typeof getDb>);
	const db = marketDatabase({ STORAGE_DRIVER: "postgres" } as AppEnv);
	const read = db.prepare("SELECT id FROM marketplace_installs WHERE user_id=? AND entry_id=?").bind("user", "demo");
	expect(await read.first()).toEqual({ id: "installed" });
	expect(executeQuery.mock.calls[0][0]).toMatchObject({ sql: "SELECT id FROM marketplace_installs WHERE user_id=$1 AND entry_id=$2", parameters: ["user", "demo"] });
	const update = db.prepare("UPDATE marketplace_installs SET enabled=? WHERE id=?").bind(0, "installed");
	expect((await db.batch([update]))[0].meta.changes).toBe(1);
	executeQuery.mockRejectedValueOnce(new Error("fixture abort"));
	await expect(db.batch([update, read])).rejects.toThrow("fixture abort");
	expect(transaction).toHaveBeenCalledTimes(2);
	expect(executeQuery).toHaveBeenCalledTimes(3);
});
import type { AppEnv } from "../env";

type Row = Record<string, unknown>;
function mockEnv(): AppEnv {
	const rows: Row[] = [];
	const DB = {
		prepare(sql: string) {
			let params: unknown[] = [];
			const statement = {
				bind(...args: unknown[]) { params = args; return statement; },
				async run() {
					if (sql.includes("INSERT INTO marketplace_entries")) {
						const [id, version, kind, name, description, publisher, source_url, source_repo, license, permissions, metadata, content, updated_at] = params;
						const old = rows.find((r) => r.id === id && r.version === version);
						const row = { id, version, kind, name, description, publisher, source_url, source_repo, license, permissions, metadata, content, approved: 1, updated_at };
						if (old) Object.assign(old, row); else rows.push(row);
					}
					return { success: true };
				},
				async all<T>() {
					return { results: rows.filter((r) => r.approved === 1 && (!params.length || r.kind === params[0])).map((r) => ({ ...r })) as T[] };
				},
				async first<T>() {
					return (rows.find((r) => r.id === params[0] && r.version === params[1] && r.approved === 1) ?? null) as T | null;
				},
			};
			return statement as never;
		},
	} as unknown as D1Database;
	return { DB } as AppEnv;
}

describe("marketplace catalog", () => {
	it("lists only approved versions and preserves source/license/permissions metadata", async () => {
		const env = mockEnv();
		await approveMarketplaceEntry(env, { id: "demo", version: "1.0.0", kind: "skill", name: "Demo", description: "",
			publisher: "publisher", source_url: "https://example.invalid/skill", source_repo: "https://example.invalid/repo",
			license: "MIT", permissions: ["network.fetch"], metadata: { scripts: false }, content: "unexecuted text" });
		const entries = await listMarketplace(env);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ version: "1.0.0", license: "MIT", source_repo: "https://example.invalid/repo", permissions: ["network.fetch"] });
		expect((await findMarketplaceEntry(env, "demo", "1.0.0"))?.content).toBe("unexecuted text");
		expect(await findMarketplaceEntry(env, "demo", "2.0.0")).toBeNull();
	});
});
