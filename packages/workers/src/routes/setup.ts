/**
 * 首次部署初始化：创建第一个管理员账号
 *
 * 仅在 users 表为空时可用；初始化完成后永久关闭，避免被重复注册。
 * 如果配置了 SETUP_TOKEN，则请求需携带 x-setup-token 头。
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo } from "../middleware/auth";
import { badRequest, conflict, forbidden } from "../lib/api-error";
import { hashPassword } from "../lib/password";
import { issueTokens } from "../services/auth";

export const setupRoutes = new Hono<HonoApp>();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw badRequest(`${label}不能为空`);
	}
	return value.trim();
}

setupRoutes.get("/status", async (c) => {
	const total = await repo(c.env).users.count();
	return c.json({
		initialized: total > 0,
		app_name: c.env.APP_NAME ?? "Pika AI",
		setup_token_required: Boolean(c.env.SETUP_TOKEN),
	});
});

setupRoutes.post("/", async (c) => {
	const r = repo(c.env);
	if ((await r.users.count()) > 0) {
		throw conflict("系统已完成初始化，请直接登录");
	}
	if (c.env.SETUP_TOKEN && c.req.header("x-setup-token") !== c.env.SETUP_TOKEN) {
		throw forbidden("初始化令牌不正确");
	}

	const body = (await c.req.json()) as {
		email?: string;
		username?: string;
		password?: string;
	};
	const email = requireString(body.email, "邮箱").toLowerCase();
	const username = requireString(body.username, "用户名");
	const password = requireString(body.password, "密码");
	if (!EMAIL_RE.test(email)) throw badRequest("邮箱格式不正确");
	if (username.length < 2 || username.length > 32) throw badRequest("用户名长度需为 2-32");
	if (password.length < 8) throw badRequest("密码至少 8 位");

	const user = await r.users.create({
		email,
		username,
		password: hashPassword(password),
		role: "admin",
		email_verified_at: new Date().toISOString(),
	});

	return c.json(await issueTokens(c.env, user, c.req.header("user-agent")), 201);
});
