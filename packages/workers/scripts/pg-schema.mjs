import { readdir, readFile } from "node:fs/promises";

export async function* schemaStatements({ seed = true } = {}) {
	const directory = new URL("../migrations/", import.meta.url);
	for (const file of (await readdir(directory))
		.filter((f) => f.endsWith(".sql"))
		.sort()) {
		const raw = await readFile(new URL(file, directory), "utf8");
		const statements = raw
			.replace(/^\s*--[^\r\n]*/gm, "")
			.replace(/INSERT OR (?:IGNORE|REPLACE) INTO/gi, "INSERT INTO")
			.replace(/\bINTEGER\b/gi, "BIGINT")
			.replace(/\bREAL\b/gi, "DOUBLE PRECISION")
			.replace(
				/\bADD COLUMN (?!IF NOT EXISTS\b)/gi,
				"ADD COLUMN IF NOT EXISTS ",
			)
			.split(/;\s*(?:\r?\n|$)/)
			.map((s) => s.trim())
			.filter(Boolean);
		for (let text of statements) {
			if (/^INSERT\s/i.test(text)) {
				if (!seed && !/^INSERT INTO schema_migrations\b/i.test(text)) continue;
				if (!/ON CONFLICT/i.test(text)) text += " ON CONFLICT DO NOTHING";
			}
			yield { file, text };
		}
	}
}
