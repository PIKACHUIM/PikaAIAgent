// Bun runs the same Fetch handler as Workers. Go owns the public listener.
import app from "../src/app.ts";
import { runMaintenance } from "../src/services/maintenance.ts";
import { runRoutines } from "../src/services/routines.ts";

const env = {
	...process.env,
	STORAGE_DRIVER: "postgres",
	STORAGE_BACKEND: "s3",
	PAYMENT_PUBLIC_URL: process.env.PAYMENT_PUBLIC_URL || process.env.SAHAYI_PUBLIC_URL,
};
for (const name of ["DATABASE_URL", "JWT_SECRET", "SETUP_TOKEN", "SAHAYI_PUBLIC_URL"]) {
	if (!env[name]) throw new Error(`Missing ${name}`);
}
if (env.JWT_SECRET.length < 32) throw new Error("JWT_SECRET requires at least 32 characters");
const port = Number(env.SAHAYI_BUSINESS_PORT || 8788);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SAHAYI_BUSINESS_PORT");
const server = Bun.serve({
	hostname: "127.0.0.1",
	port,
	idleTimeout: 0,
	maxRequestBodySize: 52 * 1024 * 1024,
	fetch(req) {
		const path = new URL(req.url).pathname;
		const remotePrefix = "/api/remote/v1";
		const workspaceConfig = /^\/api\/remote\/v1\/devices\/[^/]+\/workspaces\/[^/]+\/config\//.test(path);
		if (!workspaceConfig && path !== `${remotePrefix}/recent-session` && (path === remotePrefix || path.startsWith(`${remotePrefix}/`))) {
			return new Response(null, { status: 404 });
		}
		return app.fetch(req, env);
	},
});
console.info(`Sahayi business API listening on ${server.url}`);

// Align each job to its own UTC boundary; never start a second copy while it runs.
function schedule(interval, job) {
	setTimeout(async () => {
		try { await job(); }
		catch (error) { console.error("[Cron]", error); }
		finally { schedule(interval, job); }
	}, interval - Date.now() % interval);
}
schedule(60_000, () => runRoutines(env));
schedule(6 * 3_600_000, () => runMaintenance(env, false));
