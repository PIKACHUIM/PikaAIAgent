/**
 * 加密工具：哈希、随机串、API Key、AES-GCM 加解密
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	return Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export function fromHex(hex: string): Uint8Array {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

export async function sha256Hex(input: string): Promise<string> {
	return toHex(await crypto.subtle.digest("SHA-256", enc.encode(input)));
}

export function randomHex(byteLength = 32): string {
	const bytes = new Uint8Array(byteLength);
	crypto.getRandomValues(bytes);
	return toHex(bytes);
}

export function randomCode(length = 6): string {
	const digits = "0123456789";
	let out = "";
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	for (let i = 0; i < length; i++) out += digits[bytes[i] % 10];
	return out;
}

/** 生成用户 API Key：sk-sahayi-<32 hex> */
export function generateApiKey(): { key: string; prefix: string } {
	const raw = randomHex(24);
	const key = `sk-sahayi-${raw}`;
	return { key, prefix: key.slice(0, 16) };
}

/** 常量时间字符串比较 */
export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

async function importAesKey(secretHex: string): Promise<CryptoKey> {
	const raw = fromHex(secretHex.padEnd(64, "0").slice(0, 64));
	return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
		"encrypt",
		"decrypt",
	]);
}

/** 加密上游渠道 Key，结果格式：v1:<ivHex>:<cipherHex> */
export async function encryptSecret(plain: string, secretHex?: string): Promise<string> {
	if (!secretHex) return `plain:${plain}`;
	const key = await importAesKey(secretHex);
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const cipher = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		enc.encode(plain),
	);
	return `v1:${toHex(iv)}:${toHex(cipher)}`;
}

export async function decryptSecret(payload: string, secretHex?: string): Promise<string> {
	if (payload.startsWith("plain:")) return payload.slice(6);
	if (!payload.startsWith("v1:")) return payload;
	if (!secretHex) throw new Error("缺少 ENCRYPTION_KEY，无法解密渠道密钥");
	const [, ivHex, cipherHex] = payload.split(":");
	const key = await importAesKey(secretHex);
	const plain = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: fromHex(ivHex) },
		key,
		fromHex(cipherHex),
	);
	return dec.decode(plain);
}
