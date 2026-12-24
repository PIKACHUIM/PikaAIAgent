/**
 * 认证路由：/api/auth/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, conflict, unauthorized } from "../lib/api-error";
import { hashPassword, verifyPassword } from "../lib/password";
import { randomCode, randomHex } from "../lib/crypto";
import { sendVerificationCode } from "../lib/email";
import { issueTokens, toPublicUser } from "../services/auth";
import { oidcRoutes } from "./oidc";

export const authRoutes = new Hono<HonoApp>();
authRoutes.route("/oidc", oidcRoutes);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw badRequest(`${label}不能为空`);
	}
	return value.trim();
}

authRoutes.post("/send-code", async (c) => {
	const body = (await c.req.json()) as { email?: string; type?: string };
	const email = requireString(body.email, "邮箱").toLowerCase();
	const type =
		body.type === "signin" ? "signin" : body.type === "reset" ? "reset" : "signup";
	if (!EMAIL_RE.test(email)) throw badRequest("邮箱格式不正确");

	const code = randomCode(6);
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
	await repo(c.env).verificationCodes.create({ code, type, email, expires_at: expiresAt });
	await sendVerificationCode(c.env, email, code, type);
	return c.json({ ok: true, expires_in: 600 });
});

authRoutes.post("/signup", async (c) => {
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

	const r = repo(c.env);
	if (await r.users.findByEmail(email)) throw conflict("该邮箱已注册");
	if (await r.users.findByUsername(username)) throw conflict("该用户名已被占用");

	const isFirst = (await r.users.count()) === 0;
	const isAdmin = isFirst || (c.env.ADMIN_EMAIL ?? "").toLowerCase() === email;

	const user = await r.users.create({
		email,
		username,
		password: hashPassword(password),
		role: isAdmin ? "admin" : "user",
		email_verified_at: null,
	});

	const code = randomCode(6);
	await r.verificationCodes.create({
		code,
		type: "signup",
		email,
		expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
	});
	await sendVerificationCode(c.env, email, code, "signup");

	return c.json({ ok: true, user_id: user.id, need_verify: true });
});

authRoutes.post("/verify", async (c) => {
	const body = (await c.req.json()) as { email?: string; code?: string };
	const email = requireString(body.email, "邮箱").toLowerCase();
	const code = requireString(body.code, "验证码");

	const r = repo(c.env);
	const record = await r.verificationCodes.findValid(email, code, "signup");
	if (!record) throw badRequest("验证码无效或已过期");

	const user = await r.users.findByEmail(email);
	if (!user) throw badRequest("账号不存在");

	await r.verificationCodes.markUsed(record.id);
	const verified = await r.users.update(user.id, {
		email_verified_at: new Date().toISOString(),
	});
	return c.json(await issueTokens(c.env, verified, c.req.header("user-agent")));
});

authRoutes.post("/signin", async (c) => {
	const body = (await c.req.json()) as { email?: string; password?: string };
	const email = requireString(body.email, "邮箱").toLowerCase();
	const password = requireString(body.password, "密码");

	const r = repo(c.env);
	const user = await r.users.findByEmail(email);
	if (!user || !verifyPassword(password, user.password)) {
		throw unauthorized("邮箱或密码错误");
	}
	if (user.status !== "active") throw unauthorized("账号已被停用");
	if (!user.email_verified_at) throw unauthorized("邮箱尚未验证，请先完成验证");
	return c.json(await issueTokens(c.env, user, c.req.header("user-agent")));
});

authRoutes.post("/signin-code", async (c) => {
	const body = (await c.req.json()) as { email?: string; code?: string };
	const email = requireString(body.email, "邮箱").toLowerCase();
	const code = requireString(body.code, "验证码");

	const r = repo(c.env);
	const record = await r.verificationCodes.findValid(email, code, "signin");
	if (!record) throw badRequest("验证码无效或已过期");
	const user = await r.users.findByEmail(email);
	if (!user) throw badRequest("账号不存在");
	if (user.status !== "active") throw unauthorized("账号已被停用");
	await r.verificationCodes.markUsed(record.id);
	return c.json(await issueTokens(c.env, user, c.req.header("user-agent")));
});

authRoutes.post("/reset-password", async (c) => {
	const body = (await c.req.json()) as {
		email?: string;
		code?: string;
		password?: string;
	};
	const email = requireString(body.email, "邮箱").toLowerCase();
	const code = requireString(body.code, "验证码");
	const password = requireString(body.password, "密码");
	if (password.length < 8) throw badRequest("密码至少 8 位");

	const r = repo(c.env);
	const record = await r.verificationCodes.findValid(email, code, "reset");
	if (!record) throw badRequest("验证码无效或已过期");
	const user = await r.users.findByEmail(email);
	if (!user) throw badRequest("账号不存在");

	await r.verificationCodes.markUsed(record.id);
	await r.users.update(user.id, { password: hashPassword(password) });
	await r.refreshTokens.deleteByUser(user.id);
	return c.json({ ok: true });
});

authRoutes.post("/refresh", async (c) => {
	const body = (await c.req.json()) as { refresh_token?: string };
	const token = requireString(body.refresh_token, "refresh_token");

	const r = repo(c.env);
	const record = await r.refreshTokens.findByToken(token);
	if (!record || record.expires_at < new Date().toISOString()) {
		throw unauthorized("刷新令牌无效或已过期");
	}
	const user = await r.users.findById(record.user_id);
	if (!user || user.status !== "active") throw unauthorized("账号不可用");

	await r.refreshTokens.delete(token);
	return c.json(await issueTokens(c.env, user, record.device_info ?? undefined));
});

authRoutes.post("/signout", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as { refresh_token?: string };
	if (body.refresh_token) {
		await repo(c.env).refreshTokens.delete(body.refresh_token);
	}
	return c.json({ ok: true });
});

/* ------------------------------ 扫码登录 ------------------------------ */

authRoutes.post("/qr/create", async (c) => {
	const content = randomHex(24);
	const expiresIn = 300;
	await repo(c.env).qrLogins.create({
		content,
		expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
	});
	return c.json({ content, expires_in: expiresIn });
});

authRoutes.get("/qr/status", async (c) => {
	const content = c.req.query("content");
	if (!content) throw badRequest("缺少 content");
	const qr = await repo(c.env).qrLogins.findByContent(content);
	if (!qr) throw badRequest("二维码不存在");
	if (qr.status === "PENDING" && qr.expires_at < new Date().toISOString()) {
		return c.json({ status: "EXPIRED" });
	}
	return c.json({ status: qr.status });
});

authRoutes.post("/qr/confirm", requireAuth, async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { content?: string };
	const content = requireString(body.content, "content");
	const r = repo(c.env);
	const qr = await r.qrLogins.findByContent(content);
	if (!qr || qr.status !== "PENDING" || qr.expires_at < new Date().toISOString()) {
		throw badRequest("二维码已失效");
	}
	await r.qrLogins.update(qr.id, {
		status: "CONFIRMED",
		user_id: user.id,
		confirmed_at: new Date().toISOString(),
	});
	return c.json({ ok: true, user: toPublicUser(user) });
});

authRoutes.post("/qr/consume", async (c) => {
	const body = (await c.req.json()) as { content?: string };
	const content = requireString(body.content, "content");
	const r = repo(c.env);
	const qr = await r.qrLogins.findByContent(content);
	if (!qr) throw badRequest("二维码不存在");
	if (qr.status !== "CONFIRMED" || !qr.user_id) throw badRequest("二维码尚未确认");
	const user = await r.users.findById(qr.user_id);
	if (!user) throw badRequest("账号不存在");
	await r.qrLogins.update(qr.id, { status: "EXPIRED" });
	return c.json(await issueTokens(c.env, user, c.req.header("user-agent")));
});
