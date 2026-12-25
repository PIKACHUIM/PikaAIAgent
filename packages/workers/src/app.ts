/**
 * Hono 应用入口：路由挂载、CORS、错误处理
 */

import { sql } from "kysely";
import { getDb } from "./db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import type { HonoApp } from "./types/hono";
import { ApiError } from "./lib/api-error";
import { authRoutes } from "./routes/auth";
import { setupRoutes } from "./routes/setup";
import { userRoutes } from "./routes/user";
import { chatRoutes } from "./routes/chat";
import { fileRoutes } from "./routes/files";
import { adminRoutes } from "./routes/admin";
import { gatewayRoutes } from "./routes/gateway";
import { mediaRoutes } from "./routes/media";
import { skillsRoutes } from "./routes/skills";
import { workspaceRoutes } from "./routes/workspaces";
import { agentRoutes } from "./routes/agents";
import { paymentRoutes } from "./routes/payments";
import { remoteRoutes } from "./routes/remote";
import { integrationsRoutes } from "./routes/integrations";
import {
	automationsRoutes,
	memoriesRoutes,
	notesRoutes,
	projectsRoutes,
	tasksRoutes,
} from "./routes/workbench";

const DEFAULT_ORIGINS = [
	"http://localhost:5173",
	"http://localhost:4173",
	"http://tauri.localhost",
	"tauri://localhost",
	"https://tauri.localhost",
	"capacitor://localhost",
	"ionic://localhost",
	"http://localhost",
];

export const app = new Hono<HonoApp>();

// Hono 的默认日志包含整个查询串，不能记录 OIDC 回调的授权码和 state。
const requestLogger = logger();
app.use("*", (c, next) =>
	/^\/api\/auth\/oidc(?:\/|$)/.test(c.req.path) ? next() : requestLogger(c, next),
);

app.use("*", async (c, next) => {
	c.set("requestId", crypto.randomUUID());
	c.set("user", null);
	c.set("apiKeyId", null);
	await next();
});

app.use(
	"*",
	cors({
		origin: (origin, c) => {
			if (!origin) return "*";
			const raw: string = c.env?.CORS_ORIGINS ?? "";
			const configured = raw
				.split(",")
				.map((s: string) => s.trim())
				.filter(Boolean);
			const allowed = configured.length > 0 ? configured : DEFAULT_ORIGINS;
			return allowed.includes(origin) || allowed.includes("*") ? origin : allowed[0];
		},
		allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
		allowHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Setup-Token", "Idempotency-Key"],
		exposeHeaders: ["X-Conversation-Id"],
		maxAge: 86400,
	}),
);

app.get("/api/health", async (c) => {
	let db = "ok";
	try {
		await sql`select 1`.execute(getDb(c.env));
	} catch (err) {
		console.error("[Health] 数据库探测失败", err);
		db = "error";
	}
	const ok = db === "ok";
	return c.json(
		{
			ok,
			app: c.env.APP_NAME ?? "Sahayi",
			storage: (c.env.STORAGE_DRIVER ?? "d1"),
			db,
			time: new Date().toISOString(),
		},
		ok ? 200 : 503,
	);
});

app.get("/api/config", (c) =>
	c.json({
		app_name: c.env.APP_NAME ?? "Sahayi",
		storage_driver: c.env.STORAGE_DRIVER ?? "d1",
	}),
);

app.route("/api/setup", setupRoutes);
app.route("/api/auth", authRoutes);
app.route("/api/user", userRoutes);
app.route("/api/chat", chatRoutes);
app.route("/api/files", fileRoutes);
app.route("/api/media", mediaRoutes);
app.route("/api/skills", skillsRoutes);
app.route("/api/workspaces", workspaceRoutes);
app.route("/api/agents", agentRoutes);
app.route("/api/remote/v1", remoteRoutes);
app.route("/api/integrations", integrationsRoutes);
app.route("/api/payments", paymentRoutes);
app.route("/api/notes", notesRoutes);
app.route("/api/projects", projectsRoutes);
app.route("/api/tasks", tasksRoutes);
app.route("/api/memories", memoriesRoutes);
app.route("/api/automations", automationsRoutes);
app.route("/api/admin", adminRoutes);
app.route("/v1", gatewayRoutes);

app.notFound(async (c) => {
	const path = new URL(c.req.url).pathname;
	if (path.startsWith("/api/") || path.startsWith("/v1/")) {
		return c.json({ error: { code: "not_found", message: "接口不存在" } }, 404);
	}
	if (c.env.ASSETS) return c.env.ASSETS.fetch(c.req.raw);
	return c.json({ error: { code: "not_found", message: "资源不存在" } }, 404);
});

app.onError((err, c) => {
	if (err instanceof ApiError) {
		return c.json(
			{ error: { code: err.code, message: err.message, details: err.details ?? null } },
			err.status as 400,
		);
	}
	console.error("[Unhandled]", c.get("requestId"), err);
	return c.json(
		{ error: { code: "internal_error", message: "服务器内部错误" } },
		500,
	);
});

export default app;
