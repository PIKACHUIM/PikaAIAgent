import { getDb } from "../db";
import { Repo } from "../db/repo";
import type { AppEnv } from "../env";
import { processPendingJobs } from "./media-jobs";
import { runRoutines } from "./routines";

export async function runMaintenance(env: AppEnv, includeRoutines = true) {
	const r = new Repo(getDb(env));
	await r.refreshTokens.deleteExpired();
	await r.verificationCodes.deleteExpired();
	await r.qrLogins.deleteExpired();
	await processPendingJobs(env);
	if (includeRoutines) await runRoutines(env);
}
