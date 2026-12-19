import { describe, expect, it } from "vitest";
import {
	encryptSecret,
	decryptSecret,
	generateApiKey,
	sha256Hex,
	randomHex,
	timingSafeEqual,
} from "./crypto";

describe("crypto", () => {
	it("sha256 稳定且为 64 位 hex", async () => {
		const a = await sha256Hex("hello");
		expect(a).toBe(
			"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
		);
		expect(a).toHaveLength(64);
	});

	it("generateApiKey 生成 sk-sahayi- 前缀且唯一", () => {
		const a = generateApiKey();
		const b = generateApiKey();
		expect(a.key.startsWith("sk-sahayi-")).toBe(true);
		expect(a.key).not.toBe(b.key);
		expect(a.prefix).toBe(a.key.slice(0, 16));
	});

	it("randomHex 长度正确", () => {
		expect(randomHex(16)).toHaveLength(32);
	});

	it("AES-GCM 加密后可解密", async () => {
		const secret = randomHex(32);
		const encrypted = await encryptSecret("sk-upstream-key", secret);
		expect(encrypted.startsWith("v1:")).toBe(true);
		expect(await decryptSecret(encrypted, secret)).toBe("sk-upstream-key");
	});

	it("无密钥时降级为 plain 前缀", async () => {
		const payload = await encryptSecret("key");
		expect(payload).toBe("plain:key");
		expect(await decryptSecret(payload)).toBe("key");
	});

	it("常量时间比较", () => {
		expect(timingSafeEqual("abc", "abc")).toBe(true);
		expect(timingSafeEqual("abc", "abd")).toBe(false);
		expect(timingSafeEqual("abc", "ab")).toBe(false);
	});
});
