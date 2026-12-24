/**
 * 标准 OIDC 授权码登录。
 *
 * 这里故意只保存短期授权状态和一次性兑换码，不保存上游令牌。
 * 本实例没有组织级用户自动创建：issuer + subject 必须由管理员预绑定。
 */

import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { AppEnv } from "../env";
import type { User } from "../db/types";
import { getDb } from "../db";
import { repo } from "../middleware/auth";
import { randomHex } from "../lib/crypto";
import { issueTokens, type TokenPair } from "./auth";

const TRANSACTION_TTL_MS = 10 * 60 * 1000;
const HANDOFF_TTL_MS = 120 * 1000;
const TX_PREFIX = "oidc:state:";
const HANDOFF_PREFIX = "oidc:handoff:";

export interface OidcProvider {
	id: string;
	name: string;
	issuer: string;
	client_id: string;
	client_secret?: string;
}

interface OidcDiscovery {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	jwks_uri: string;
	response_types_supported?: string[];
	subject_types_supported?: string[];
	id_token_signing_alg_values_supported?: string[];
	token_endpoint_auth_methods_supported?: string[];
}

interface LoginTransaction {
	state: string;
	provider_id: string;
	nonce: string;
	code_challenge: string;
	redirect_uri: string;
	expires_at: number;
	authorization_code?: string;
	handoff_code?: string;
	handoff_expires_at?: number;
}

export class OidcError extends Error {
	constructor(
		message: string,
		public readonly kind: "bad_request" | "unauthorized" | "unavailable" | "too_many_requests" = "bad_request",
	) {
		super(message);
		this.name = "OidcError";
	}
}

function parseJson(value: string | undefined): unknown {
	if (!value) return [];
	try {
		return JSON.parse(value);
	} catch {
		return [];
	}
}

function validHttpsUrl(value: unknown, allowHttpLocalhost = false): value is string {
	if (typeof value !== "string") return false;
	try {
		const url = new URL(value);
		return url.protocol === "https:" ||
			(allowHttpLocalhost && url.protocol === "http:" &&
				(url.hostname === "localhost" || url.hostname === "127.0.0.1"));
	} catch {
		return false;
	}
}

function providerList(env: AppEnv): OidcProvider[] {
	const raw = parseJson(env.OIDC_PROVIDERS);
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const result: OidcProvider[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const input = item as Record<string, unknown>;
		const id = typeof input.id === "string" ? input.id.trim() : "";
		const issuer = typeof input.issuer === "string" ? input.issuer.trim().replace(/\/$/, "") : "";
		const clientId = typeof input.client_id === "string" ? input.client_id.trim() : "";
		if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || seen.has(id) || !clientId ||
			!validHttpsUrl(issuer)) continue;
		seen.add(id);
		result.push({
			id,
			name: typeof input.name === "string" && input.name.trim() ? input.name.trim() : id,
			issuer,
			client_id: clientId,
			client_secret: typeof input.client_secret === "string" ? input.client_secret : undefined,
		});
	}
	return result;
}

export function oidcProviders(env: AppEnv): OidcProvider[] {
	return providerList(env);
}

export function oidcConfig(env: AppEnv): { enabled: boolean; providers: Array<{ id: string; name: string; issuer: string }> } {
	const providers = providerList(env);
	return {
		enabled: providers.length > 0,
		providers: providers.map(({ id, name, issuer }) => ({ id, name, issuer })),
	};
}

function findProvider(env: AppEnv, id: string): OidcProvider {
	const provider = providerList(env).find((item) => item.id === id);
	if (!provider) throw new OidcError("OIDC Provider 不存在或未正确配置");
	return provider;
}

function redirectUri(env: AppEnv, _requestUrl: string): string {
	const value = env.OIDC_REDIRECT_URI?.trim() ?? "";
	if (!validHttpsUrl(value) || !value.endsWith("/api/auth/oidc/callback")) {
		throw new OidcError("OIDC 回调地址必须是 HTTPS 的固定 /api/auth/oidc/callback", "unavailable");
	}
	return value;
}

function discoveryUrl(issuer: string): string {
	return `${issuer}/.well-known/openid-configuration`;
}

function assertEndpoint(endpoint: unknown, label: string): string {
	if (!validHttpsUrl(endpoint)) throw new OidcError(`OIDC ${label} 地址无效`, "unavailable");
	return endpoint;
}

async function discover(provider: OidcProvider): Promise<OidcDiscovery> {
	let response: Response;
	try {
		response = await fetch(discoveryUrl(provider.issuer), {
			method: "GET",
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
			headers: { Accept: "application/json" },
		});
	} catch {
		throw new OidcError("OIDC Provider 暂时不可用", "unavailable");
	}
	if (!response.ok) throw new OidcError("OIDC discovery 响应无效", "unavailable");
	let value: unknown;
	try {
		value = await response.json();
	} catch {
		throw new OidcError("OIDC discovery 不是有效 JSON", "unavailable");
	}
	if (!value || typeof value !== "object") throw new OidcError("OIDC discovery 格式无效", "unavailable");
	const metadata = value as Record<string, unknown>;
	if (metadata.issuer !== provider.issuer ||
		!Array.isArray(metadata.response_types_supported) || !metadata.response_types_supported.includes("code") ||
		!Array.isArray(metadata.subject_types_supported) ||
		(!metadata.subject_types_supported.includes("public") && !metadata.subject_types_supported.includes("pairwise")) ||
		!Array.isArray(metadata.id_token_signing_alg_values_supported) ||
		metadata.id_token_signing_alg_values_supported.length === 0) {
		throw new OidcError("OIDC Provider 不是支持授权码流程的标准 Provider", "unavailable");
	}
	const discovery: OidcDiscovery = {
		issuer: provider.issuer,
		authorization_endpoint: assertEndpoint(metadata.authorization_endpoint, "authorization_endpoint"),
		token_endpoint: assertEndpoint(metadata.token_endpoint, "token_endpoint"),
		jwks_uri: assertEndpoint(metadata.jwks_uri, "jwks_uri"),
		response_types_supported: Array.isArray(metadata.response_types_supported) ? metadata.response_types_supported as string[] : undefined,
		subject_types_supported: Array.isArray(metadata.subject_types_supported) ? metadata.subject_types_supported as string[] : undefined,
		id_token_signing_alg_values_supported: Array.isArray(metadata.id_token_signing_alg_values_supported)
			? metadata.id_token_signing_alg_values_supported as string[] : undefined,
		token_endpoint_auth_methods_supported: Array.isArray(metadata.token_endpoint_auth_methods_supported)
			? metadata.token_endpoint_auth_methods_supported as string[] : undefined,
	};
	return discovery;
}

function base64Url(bytes: Uint8Array): string {
	let value = "";
	for (const byte of bytes) value += String.fromCharCode(byte);
	return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function pkceChallenge(verifier: string): Promise<string> {
	return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

function transactionClaimId(state: string): string {
	return `${TX_PREFIX}${state}`;
}

function handoffClaimId(code: string): string {
	return `${HANDOFF_PREFIX}${code}`;
}

async function loadClaim(env: AppEnv, id: string): Promise<{ owner: string; expiresAt: string } | null> {
	const row = await getDb(env)
		.selectFrom("gateway_claims")
		.select(["owner", "expires_at"])
		.where("id", "=", id)
		.where("expires_at", ">", new Date().toISOString())
		.executeTakeFirst();
	return row ? { owner: row.owner, expiresAt: row.expires_at } : null;
}

function parseTransaction(owner: string): LoginTransaction | null {
	try {
		const value: unknown = JSON.parse(owner);
		return value && typeof value === "object" ? value as LoginTransaction : null;
	} catch {
		return null;
	}
}

async function createClaim(env: AppEnv, id: string, transaction: LoginTransaction, ttlMs: number): Promise<boolean> {
	const db = getDb(env);
	const now = new Date().toISOString();
	const expiry = new Date(Date.now() + ttlMs).toISOString();
	const inserted = await db
		.insertInto("gateway_claims")
		.values({ id, owner: JSON.stringify(transaction), expires_at: expiry })
		.onConflict((oc) => oc.column("id").doUpdateSet({ owner: JSON.stringify(transaction), expires_at: expiry }).where("gateway_claims.expires_at", "<", now))
		.returning("id")
		.executeTakeFirst();
	return Boolean(inserted);
}

async function removeClaim(env: AppEnv, id: string, owner: string): Promise<boolean> {
	const deleted = await getDb(env)
		.deleteFrom("gateway_claims")
		.where("id", "=", id)
		.where("owner", "=", owner)
		.where("expires_at", ">", new Date().toISOString())
		.returning("id")
		.executeTakeFirst();
	return Boolean(deleted);
}

async function checkCapacity(env: AppEnv): Promise<void> {
	const now = new Date().toISOString();
	const db = getDb(env);
	await db.deleteFrom("gateway_claims")
		.where("id", "like", `${TX_PREFIX}%`)
		.where("expires_at", "<", now)
		.execute();
	const pending = await db.selectFrom("gateway_claims")
		.select("id")
		.where("id", "like", `${TX_PREFIX}%`)
		.where("expires_at", ">", now)
		.limit(100)
		.execute();
	if (pending.length >= 100) throw new OidcError("OIDC 登录请求过多，请稍后重试", "too_many_requests");
}

export async function beginOidcLogin(
	env: AppEnv,
	providerId: string,
	codeChallenge: string,
	requestUrl: string,
): Promise<{ url: string; state: string }> {
	if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) throw new OidcError("PKCE S256 code_challenge 格式无效");
	const provider = findProvider(env, providerId);
	const metadata = await discover(provider);
	const state = randomHex(32);
	const nonce = randomHex(32);
	const callback = redirectUri(env, requestUrl);
	if (metadata.token_endpoint_auth_methods_supported?.includes("none") === false && !provider.client_secret) {
		throw new OidcError("OIDC Provider 需要客户端密钥，但当前未配置", "unavailable");
	}
	const transaction: LoginTransaction = {
		state,
		provider_id: provider.id,
		nonce,
		code_challenge: codeChallenge,
		redirect_uri: callback,
		expires_at: Date.now() + TRANSACTION_TTL_MS,
	};
	await checkCapacity(env);
	if (!await createClaim(env, transactionClaimId(state), transaction, TRANSACTION_TTL_MS)) {
		throw new OidcError("OIDC 登录状态冲突，请重新开始", "unavailable");
	}
	const authorization = new URL(metadata.authorization_endpoint);
	authorization.searchParams.set("response_type", "code");
	authorization.searchParams.set("client_id", provider.client_id);
	authorization.searchParams.set("redirect_uri", callback);
	authorization.searchParams.set("scope", "openid profile email");
	authorization.searchParams.set("state", state);
	authorization.searchParams.set("nonce", nonce);
	authorization.searchParams.set("code_challenge", codeChallenge);
	authorization.searchParams.set("code_challenge_method", "S256");
	return { url: authorization.toString(), state };
}

export async function acceptOidcCallback(
	env: AppEnv,
	state: string,
	authorizationCode: string,
	cookieState: string | undefined,
): Promise<string> {
	if (!/^[a-f0-9]{64}$/.test(state) || !cookieState || cookieState !== state || !authorizationCode || authorizationCode.length > 2048) {
		throw new OidcError("OIDC state 校验失败", "unauthorized");
	}
	const stateId = transactionClaimId(state);
	const claim = await loadClaim(env, stateId);
	const transaction = claim ? parseTransaction(claim.owner) : null;
	if (!claim || !transaction || transaction.state !== state || transaction.authorization_code) {
		throw new OidcError("OIDC 登录状态无效或已过期", "unauthorized");
	}
	const claimOwner = claim.owner;
	const handoffCode = randomHex(24);
	const updated: LoginTransaction = {
		...transaction,
		authorization_code: authorizationCode,
		handoff_code: handoffCode,
		handoff_expires_at: Date.now() + HANDOFF_TTL_MS,
	};
	// A conditional claim consumes browser state exactly once even across Worker isolates.
	if (!await removeClaim(env, stateId, claimOwner)) throw new OidcError("OIDC 登录状态已使用或过期", "unauthorized");
	if (!await createClaim(env, handoffClaimId(handoffCode), updated, HANDOFF_TTL_MS)) {
		throw new OidcError("OIDC 一次性代码生成失败", "unavailable");
	}
	return handoffCode;
}

function bindingFor(env: AppEnv, issuer: string, subject: string): string | null {
	const raw = parseJson(env.OIDC_USER_BINDINGS);
	if (!Array.isArray(raw)) return null;
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const binding = item as Record<string, unknown>;
		if (binding.issuer === issuer && binding.subject === subject && typeof binding.user_id === "string") {
			return binding.user_id;
		}
	}
	return null;
}

async function verifyIdToken(
	idToken: string,	provider: OidcProvider,	metadata: OidcDiscovery,	nonce: string,
): Promise<{ issuer: string; subject: string }> {
	if (!idToken || idToken.split(".").length !== 3) throw new OidcError("OIDC 未返回有效 id_token", "unauthorized");
	let header: { alg?: string };
	try { header = decodeProtectedHeader(idToken); } catch { throw new OidcError("OIDC id_token 头无效", "unauthorized"); }
	const supportedAlgorithms = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"]);
	if (!header.alg || !supportedAlgorithms.has(header.alg) || metadata.id_token_signing_alg_values_supported &&
		!metadata.id_token_signing_alg_values_supported.includes(header.alg)) {
		throw new OidcError("OIDC id_token 签名算法不受支持", "unauthorized");
	}
	try {
		const result = await jwtVerify(idToken, createRemoteJWKSet(new URL(metadata.jwks_uri)), {
			issuer: provider.issuer,
			audience: provider.client_id,
			algorithms: [header.alg],
		});
		const payload = result.payload;
		if (payload.iss !== provider.issuer || payload.nonce !== nonce ||
			typeof payload.sub !== "string" || !payload.sub ||
			typeof payload.iat !== "number" || typeof payload.exp !== "number") {
			throw new Error("claims");
		}
		if (payload.azp !== undefined && payload.azp !== provider.client_id) {
			throw new Error("azp");
		}
		if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== provider.client_id) {
			throw new Error("azp");
		}
		return { issuer: provider.issuer, subject: payload.sub };
	} catch {
		throw new OidcError("OIDC id_token 签名或 claims 校验失败", "unauthorized");
	}
}

export async function exchangeOidcCode(
	env: AppEnv,	handoffCode: string,	codeVerifier: string,	deviceInfo?: string,
): Promise<TokenPair> {
	if (!/^[a-f0-9]{48}$/.test(handoffCode) || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
		throw new OidcError("OIDC 兑换参数无效");
	}
	const handoffId = handoffClaimId(handoffCode);
	const claim = await loadClaim(env, handoffId);
	const transaction = claim ? parseTransaction(claim.owner) : null;
	if (!claim || !transaction || transaction.handoff_code !== handoffCode ||
		(transaction.handoff_expires_at ?? 0) <= Date.now() || !transaction.authorization_code) {
		throw new OidcError("OIDC 兑换码无效或已过期", "unauthorized");
	}
	const claimOwner = claim.owner;
	if (await pkceChallenge(codeVerifier) !== transaction.code_challenge) {
		throw new OidcError("PKCE code_verifier 校验失败", "unauthorized");
	}
	// 先删除兑换记录，避免同一个授权码被并发重放；失败也不会留下可重试的凭证。
	if (!await removeClaim(env, handoffId, claimOwner)) throw new OidcError("OIDC 兑换码已使用", "unauthorized");
	const provider = findProvider(env, transaction.provider_id);
	const metadata = await discover(provider);
	const form = new URLSearchParams({
		grant_type: "authorization_code",
		code: transaction.authorization_code!,
		redirect_uri: transaction.redirect_uri,
		client_id: provider.client_id,
		code_verifier: codeVerifier,
	});
	const tokenHeaders = new Headers({ Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" });
	if (provider.client_secret) {
		const methods = metadata.token_endpoint_auth_methods_supported;
		if (methods?.includes("client_secret_basic") && !methods.includes("client_secret_post")) {
			tokenHeaders.set("Authorization", `Basic ${btoa(`${provider.client_id}:${provider.client_secret}`)}`);
		} else if (!methods || methods.includes("client_secret_post")) {
			form.set("client_secret", provider.client_secret);
		} else {
			throw new OidcError("OIDC Token Endpoint 不支持已配置的客户端认证方式", "unavailable");
		}
	} else if (metadata.token_endpoint_auth_methods_supported &&
		!metadata.token_endpoint_auth_methods_supported.includes("none")) {
		throw new OidcError("OIDC Provider 需要客户端密钥，但当前未配置", "unavailable");
	}
	let response: Response;
	try {
		response = await fetch(metadata.token_endpoint, {
			method: "POST",
			headers: tokenHeaders,
			signal: AbortSignal.timeout(10_000),
			redirect: "error",
			body: form.toString(),
		});
	} catch {
		throw new OidcError("OIDC Token Endpoint 暂时不可用", "unavailable");
	}
	if (!response.ok) throw new OidcError("OIDC 授权码兑换失败", "unauthorized");
	let tokenResponse: unknown;
	try { tokenResponse = await response.json(); } catch { throw new OidcError("OIDC Token Endpoint 响应无效", "unauthorized"); }
	if (!tokenResponse || typeof tokenResponse !== "object" || typeof (tokenResponse as Record<string, unknown>).id_token !== "string") {
		throw new OidcError("OIDC Token Endpoint 未返回 id_token", "unauthorized");
	}
	const identity = await verifyIdToken((tokenResponse as Record<string, string>).id_token, provider, metadata, transaction.nonce);
	const userId = bindingFor(env, identity.issuer, identity.subject);
	if (!userId) throw new OidcError("该 OIDC 身份未预绑定本地用户", "unauthorized");
	const user = await repo(env).users.findById(userId);
	if (!user || user.status !== "active") throw new OidcError("OIDC 绑定的本地账号不可用", "unauthorized");
	return issueTokens(env, user as User, deviceInfo);
}
