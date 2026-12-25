/**
 * Worker 入口：fetch + 定时清理
 */

import app from "./app";
import { runMaintenance } from "./services/maintenance";
import { runRoutines } from "./services/routines";
import type { AppEnv } from "./env";

export { RemoteRelay } from "./services/remote-relay";

export default {
	fetch(request: Request, env: AppEnv, ctx: ExecutionContext) {
		const match = new URL(request.url).pathname.match(
			/^\/api\/remote\/v1\/socket\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/,
		);
		if (match && env.REMOTE_RELAY && !env.REMOTE_RELAY_URL) {
			if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
				return new Response(null, { status: 426 });
			}
			const protocol = request.headers.get("Sec-WebSocket-Protocol");
			if (protocol !== "sahayi-remote-v1") return new Response(null, { status: 400 });
			return env.REMOTE_RELAY.getByName(match[1]).fetch(request);
		}
		return app.fetch(request, env, ctx);
	},

	async scheduled(event: ScheduledController, env: AppEnv, ctx: ExecutionContext) {
		const job = event.cron === "* * * * *" ? runRoutines(env) : runMaintenance(env, false);
		ctx.waitUntil(job.catch((err) => console.error("[Cron]", err)));
	},
} satisfies ExportedHandler<AppEnv>;
