/**
 * 认证中间件：支持 JWT 与用户 API Key 两种凭证
 */

import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { getDb } from "../db";
import { Repo } from "../db/repo";
import { forbidden, unauthorized } from "../lib/api-error";
import { sha256Hex } from "../lib/crypto";
import { verifyAccessToken } from "../lib/jwt";
import type { HonoApp } from "../types/hono";
import type { User } from "../db/types";

export function repo(env: AppEnv): Repo {
	return new Repo(getDb(env));
}

function extractToken(c: {
	req: { header: (n: string) => string | undefined };
}): string | null {
	const header = c.req.header("authorization");
	if (header?.startsWith("Bearer ")) return header.slice(7).trim();
	const apiKey = c.req.header("x-api-key");
	if (apiKey) return apiKey.trim();
	return null;
}

/** 解析凭证并挂载 user；无效凭证直接 401 */
export const requireAuth = createMiddleware<HonoApp>(async (c, next) => {
	const token = extractToken(c);
	if (!token) throw unauthorized();

	const r = repo(c.env);

	if (token.startsWith("sk-sahayi-")) {
		const hash = await sha256Hex(token);
		const key = await r.apiKeys.findByHash(hash);
		if (!key || key.status !== "active") throw unauthorized("API Key 无效或已吊销");
		if (key.expires_at && key.expires_at < new Date().toISOString()) {
			throw unauthorized("API Key 已过期");
		}
		const user = await r.users.findById(key.user_id);
		if (!user || user.status !== "active") throw unauthorized("账号不可用");
		c.set("user", user);
		c.set("apiKeyId", key.id);
		await r.apiKeys.touch(key.id);
		await next();
		return;
	}

	const payload = await verifyAccessToken(c.env, token);
	if (!payload) throw unauthorized();
	const user = await r.users.findById(payload.sub);
	if (!user) throw unauthorized("账号不存在");
	if (user.status !== "active") throw forbidden("账号已被停用或封禁");
	c.set("user", user);
	c.set("apiKeyId", null);
	await next();
});

/** 需要管理员角色 */
export const requireAdmin = createMiddleware<HonoApp>(async (c, next) => {
	const user = c.get("user") as User | null;
	if (!user) throw unauthorized();
	if (user.role !== "admin") throw forbidden("需要管理员权限");
	await next();
});
