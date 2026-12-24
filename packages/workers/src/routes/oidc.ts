import { Hono } from "hono";
import { getSignedCookie, setSignedCookie } from "hono/cookie";
import type { HonoApp } from "../types/hono";
import { ApiError, badRequest, tooManyRequests, unauthorized } from "../lib/api-error";
import {
	OidcError,
	acceptOidcCallback,
	beginOidcLogin,
	exchangeOidcCode,
	oidcConfig,
} from "../services/oidc";

export const oidcRoutes = new Hono<HonoApp>();
const STATE_COOKIE = "sahayi_oidc_state";

function fail(error: OidcError): never {
	if (error.kind === "unauthorized") throw unauthorized(error.message);
	if (error.kind === "too_many_requests") throw tooManyRequests(error.message);
	if (error.kind === "unavailable") throw new ApiError(503, "oidc_unavailable", error.message);
	throw badRequest(error.message);
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>\"']/g, (character) => ({
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		"\"": "&quot;",
		"'": "&#39;",
	}[character]!));
}

// These routes carry OAuth codes and browser-bound state; never cache their responses.
oidcRoutes.use("*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	c.header("Referrer-Policy", "no-referrer");
	await next();
});

oidcRoutes.get("/config", (c) => c.json(oidcConfig(c.env)));

oidcRoutes.get("/start", async (c) => {
	let result: Awaited<ReturnType<typeof beginOidcLogin>>;
	try {
		result = await beginOidcLogin(
			c.env,
			c.req.query("provider") ?? "",
			c.req.query("code_challenge") ?? "",
			c.req.url,
		);
	} catch (error) {
		if (error instanceof OidcError) fail(error);
		throw error;
	}
	await setSignedCookie(c, STATE_COOKIE, result.state, c.env.JWT_SECRET, {
		prefix: "host",
		httpOnly: true,
		secure: true,
		sameSite: "Lax",
		maxAge: 600,
	});
	return c.redirect(result.url, 302);
});

oidcRoutes.get("/callback", async (c) => {
	const signedState = await getSignedCookie(c, c.env.JWT_SECRET, STATE_COOKIE, "host");
	const providerError = c.req.query("error");
	if (providerError) {
		return c.html(
			"<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Sign-in failed</title><h1>Sign-in failed</h1><p>Close this page and try again.</p></html>",
			400,
		);
	}
	try {
		const code = await acceptOidcCallback(
			c.env,
			c.req.query("state") ?? "",
			c.req.query("code") ?? "",
			typeof signedState === "string" ? signedState : undefined,
		);
		const safeCode = escapeHtml(code);
		return c.html(
			`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"><title>Return to NSGo</title></head><body><h1>Sign-in verified</h1><p>Copy this one-time code into NSGo. It expires in 2 minutes.</p><code>${safeCode}</code><p>You can close this window after exchanging the code in NSGo.</p></body></html>`,
			200,
		);
	} catch (error) {
		if (error instanceof OidcError) fail(error);
		throw error;
	} finally {
		await setSignedCookie(c, STATE_COOKIE, "", c.env.JWT_SECRET, {
			prefix: "host",
			httpOnly: true,
			secure: true,
			sameSite: "Lax",
			maxAge: 0,
		});
	}
});

oidcRoutes.post("/exchange", async (c) => {
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		throw badRequest("OIDC 兑换请求必须是 JSON");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("OIDC 兑换参数无效");
	const input = body as Record<string, unknown>;
	if (typeof input.code !== "string" || typeof input.code_verifier !== "string") {
		throw badRequest("OIDC 兑换需要 code 和 code_verifier");
	}
	try {
		return c.json(await exchangeOidcCode(c.env, input.code, input.code_verifier, c.req.header("user-agent")));
	} catch (error) {
		if (error instanceof OidcError) fail(error);
		throw error;
	}
});
