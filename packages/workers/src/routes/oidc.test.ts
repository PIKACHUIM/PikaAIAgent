import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { oidcRoutes } from "./oidc";
import type { AppEnv } from "../env";
import type { User } from "../db/types";

const claims = new Map<string, { id: string; owner: string; expires_at: string }>();
const settings = new Map<string, string>();
const user: User = {
	id: "usr_1",
	email: "bound@example.com",
	username: "bound",
	password: "not-used",
	avatar: null,
	email_verified_at: new Date().toISOString(),
	role: "user",
	status: "active",
	group_id: "default",
	balance_micros: 0,
	created_at: new Date().toISOString(),
	updated_at: new Date().toISOString(),
};

function queryBuilder(table: string, mode: "select" | "insert" | "delete") {
	let id = "";
	let owner = "";
	let values: { id: string; owner: string; expires_at: string } | undefined;
	const builder: any = {
		select: () => builder,
		selectAll: () => builder,
		where: (column: string, operator: string, value: string) => {
			if (column === "id" && operator === "=") id = value;
			if (column === "owner" && operator === "=") owner = value;
			return builder;
		},
		limit: () => builder,
		values: (input: typeof values) => {
			values = input;
			return builder;
		},
		onConflict: () => builder,
		returning: () => builder,
		executeTakeFirst: async () => {
			if (mode === "select") {
				const item = claims.get(id);
				return item && item.expires_at > new Date().toISOString() ? item : undefined;
			}
			if (mode === "insert") {
				if (!values) return undefined;
				const old = claims.get(values.id);
				if (old && old.expires_at > new Date().toISOString()) return undefined;
				claims.set(values.id, values);
				return { id: values.id };
			}
			const item = claims.get(id);
			if (!item || item.owner !== owner || item.expires_at <= new Date().toISOString()) return undefined;
			claims.delete(id);
			return { id };
		},
		execute: async () => {
			if (mode === "delete" && id) claims.delete(id);
			if (mode === "select") return [...claims.values()];
			return [];
		},
	};
	return builder;
}

const db = {
	selectFrom: (table: string) => queryBuilder(table, "select"),
	insertInto: (table: string) => queryBuilder(table, "insert"),
	deleteFrom: (table: string) => queryBuilder(table, "delete"),
};

vi.mock("../db", () => ({ getDb: vi.fn(() => db) }));
vi.mock("../middleware/auth", () => ({
	repo: vi.fn(() => ({
		settings: {
			get: vi.fn(async (key: string) => settings.get(key) ?? null),
			set: vi.fn(async (key: string, value: string) => settings.set(key, value)),
		},
		users: { findById: vi.fn(async (id: string) => id === user.id ? user : null) },
		refreshTokens: { create: vi.fn(async () => undefined) },
	})),
}));

const issuer = "https://idp.example.test";
const env = {
	JWT_SECRET: "oidc-test-signing-secret",
	OIDC_REDIRECT_URI: "https://sahayi.example.test/api/auth/oidc/callback",
	OIDC_PROVIDERS: JSON.stringify([{ id: "mock", name: "Mock IdP", issuer, client_id: "sahayi-client" }]),
	OIDC_USER_BINDINGS: JSON.stringify([{ issuer, subject: "subject-1", user_id: user.id }]),
} as AppEnv;

function verifierAndChallenge() {
	const verifier = "a".repeat(64);
	return crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then((digest) => {
		let binary = "";
		for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
		return { verifier, challenge: btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
	});
}

describe("托管 OIDC 登录", () => {
	beforeEach(() => {
		oidcRoutes.onError((error, c) => {
			const status = "status" in error ? error.status : 500;
			return c.json({ message: error.message }, status as 400);
		});
		claims.clear();
		settings.clear();
		vi.restoreAllMocks();
	});

	it("仅接受标准 discovery，完成 state、nonce、PKCE 和预绑定身份兑换", async () => {
		const { privateKey, publicKey } = await generateKeyPair("RS256");
		const jwk = await exportJWK(publicKey);
		jwk.kid = "mock-key";
		let idToken = "";
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === `${issuer}/.well-known/openid-configuration`) {
				return new Response(JSON.stringify({
					issuer,
					authorization_endpoint: `${issuer}/authorize`,
					token_endpoint: `${issuer}/token`,
					jwks_uri: `${issuer}/jwks`,
					response_types_supported: ["code"],
					subject_types_supported: ["public"],
					id_token_signing_alg_values_supported: ["RS256"],
				}), { status: 200 });
			}
			if (url === `${issuer}/token`) {
				const body = String(init?.body);
				expect(body).toContain("code_verifier=");
				return new Response(JSON.stringify({ id_token: idToken, access_token: "never-returned-to-client" }), { status: 200 });
			}
			if (url === `${issuer}/jwks`) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
			throw new Error(`unexpected mock IdP URL ${url}`);
		}));

		const { verifier, challenge } = await verifierAndChallenge();
		const start = await oidcRoutes.request(`/start?provider=mock&code_challenge=${challenge}`, { method: "GET" }, env);
		expect(start.status).toBe(302);
		const location = new URL(start.headers.get("location")!);
		expect(location.searchParams.get("state")).toMatch(/^[a-f0-9]{64}$/);
		expect(location.searchParams.get("nonce")).toMatch(/^[a-f0-9]{64}$/);
		expect(location.searchParams.get("code_challenge")).toBe(challenge);
		expect(location.searchParams.get("code_challenge_method")).toBe("S256");
		expect(location.search).not.toContain("token");
		const cookie = start.headers.get("set-cookie")!;
		const nonce = location.searchParams.get("nonce")!;
		idToken = await new SignJWT({ nonce })
			.setProtectedHeader({ alg: "RS256", kid: "mock-key" })
			.setIssuer(issuer)
			.setAudience("sahayi-client")
			.setSubject("subject-1")
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(privateKey);

		const callback = await oidcRoutes.request(
			`/callback?code=mock-authorization-code&state=${location.searchParams.get("state")}`,
			{ headers: { Cookie: cookie } },
			env,
		);
		expect(callback.status).toBe(200);
		const handoff = (await callback.text()).match(/<code>([a-f0-9]{48})<\/code>/)?.[1];
		expect(handoff).toMatch(/^[a-f0-9]{48}$/);
		expect(callback.headers.get("cache-control")).toBe("no-store");

		const exchanged = await oidcRoutes.request("/exchange", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: handoff, code_verifier: verifier }),
		}, env);
		expect(exchanged.status).toBe(200);
		expect((await exchanged.json()) as Record<string, unknown>).toMatchObject({ token_type: "Bearer", user: { id: user.id } });
		const replay = await oidcRoutes.request("/exchange", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: handoff, code_verifier: verifier }),
		}, env);
		expect(replay.status).toBe(401);
	});

	it("拒绝非标准 discovery，不按 email 静默接管身份", async () => {
		expect((await (await import("../services/oidc")).oidcConfig(env)).enabled).toBe(true);
		const unknown = { ...env, OIDC_USER_BINDINGS: JSON.stringify([]) } as AppEnv;
		const { challenge } = await verifierAndChallenge();
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("openid-configuration")) return new Response(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }));
			return new Response("{}", { status: 400 });
		}));
		const response = await oidcRoutes.request(`/start?provider=mock&code_challenge=${challenge}`, {}, unknown);
		expect(response.status).toBe(503);
	});
});
