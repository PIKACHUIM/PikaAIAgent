/**
 * Worker 入口：fetch + 定时清理
 */

import app from "./app";
import { getDb } from "./db";
import { Repo } from "./db/repo";
import type { AppEnv } from "./env";
import { processPendingJobs } from "./services/media-jobs";
import { runRoutines } from "./services/routines";

export default {
	fetch: app.fetch,

	async scheduled(_event: ScheduledController, env: AppEnv, ctx: ExecutionContext) {
		ctx.waitUntil(
			(async () => {
				const r = new Repo(getDb(env));
				await r.refreshTokens.deleteExpired();
				await r.verificationCodes.deleteExpired();
				await r.qrLogins.deleteExpired();
				await processPendingJobs(env);
				await runRoutines(env);
			})().catch((err) => console.error("[Cron]", err)),
		);
	},
} satisfies ExportedHandler<AppEnv>;
