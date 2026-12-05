import postgres from "postgres";
import { schemaStatements } from "./pg-schema.mjs";

if (!process.env.DATABASE_URL) throw new Error("缺少 DATABASE_URL");
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
try {
	await sql.begin(async (tx) => {
		for await (const { text } of schemaStatements()) await tx.unsafe(text);
	});
	console.log("[migrate] 完成");
} finally {
	await sql.end();
}
