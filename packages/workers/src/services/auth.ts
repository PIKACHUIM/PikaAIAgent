/**
 * 认证服务：令牌签发、用户信息脱敏
 */

import type { AppEnv } from "../env";
import type { User } from "../db/types";
import { repo } from "../middleware/auth";
import { randomHex } from "../lib/crypto";
import { signAccessToken } from "../lib/jwt";

export interface PublicUser {
	id: string;
	email: string;
	username: string;
	avatar: string;
	role: "user" | "admin";
	status: "active" | "suspended" | "banned";
	group_id: string | null;
	balance_micros: number;
	email_verified: boolean;
	created_at: string;
}

export function toPublicUser(user: User): PublicUser {
	return {
		id: user.id,
		email: user.email,
		username: user.username,
		avatar: user.avatar ?? "",
		role: user.role,
		status: user.status,
		group_id: user.group_id,
		balance_micros: user.balance_micros,
		email_verified: Boolean(user.email_verified_at),
		created_at: user.created_at,
	};
}

export interface TokenPair {
	access_token: string;
	refresh_token: string;
	token_type: "Bearer";
	expires_in: number;
	user: PublicUser;
}

const ACCESS_TTL_SECONDS = 7 * 24 * 3600;

export async function issueTokens(
	env: AppEnv,
	user: User,
	deviceInfo?: string,
): Promise<TokenPair> {
	const accessToken = await signAccessToken(env, { sub: user.id, role: user.role });
	const refreshToken = randomHex(32);
	const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
	await repo(env).refreshTokens.create({
		user_id: user.id,
		token: refreshToken,
		expires_at: expiresAt,
		device_info: deviceInfo ?? null,
	});
	return {
		access_token: accessToken,
		refresh_token: refreshToken,
		token_type: "Bearer",
		expires_in: ACCESS_TTL_SECONDS,
		user: toPublicUser(user),
	};
}
