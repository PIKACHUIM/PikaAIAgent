/**
 * JWT 签发与校验
 */

import { SignJWT, jwtVerify } from "jose";
import type { AppEnv } from "../env";

export interface AccessTokenPayload {
	sub: string;
	role: "user" | "admin";
	typ: "access";
}

const ISSUER = "pika-ai";
const encoder = new TextEncoder();

function key(env: AppEnv): Uint8Array {
	return encoder.encode(env.JWT_SECRET || "dev-insecure-secret");
}

export async function signAccessToken(
	env: AppEnv,
	payload: { sub: string; role: "user" | "admin" },
	expiresIn = "7d",
): Promise<string> {
	return new SignJWT({ role: payload.role, typ: "access" })
		.setProtectedHeader({ alg: "HS256" })
		.setSubject(payload.sub)
		.setIssuer(ISSUER)
		.setIssuedAt()
		.setExpirationTime(expiresIn)
		.sign(key(env));
}

export async function verifyAccessToken(
	env: AppEnv,
	token: string,
): Promise<AccessTokenPayload | null> {
	try {
		const { payload } = await jwtVerify(token, key(env), { issuer: ISSUER });
		if (payload.typ !== "access" || !payload.sub) return null;
		return {
			sub: payload.sub,
			role: (payload.role as "user" | "admin") ?? "user",
			typ: "access",
		};
	} catch {
		return null;
	}
}
