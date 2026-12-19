import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../env";
import {
	assertPublicUrl,
	braveSearch,
	fetchPage,
	stripHtml,
} from "./builtin-tools";

const env = { BRAVE_API_KEY: "test-key" } as unknown as AppEnv;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("assertPublicUrl", () => {
	it("accepts public http(s) urls", () => {
		expect(assertPublicUrl("https://example.com/a").hostname).toBe("example.com");
		expect(assertPublicUrl("http://example.com").protocol).toBe("http:");
	});

	it("rejects private and non-http targets", () => {
		for (const url of [
			"http://localhost:8787/api",
			"http://127.0.0.1/",
			"http://10.0.0.1/",
			"http://192.168.1.1/",
			"http://169.254.169.254/latest/meta-data",
			"http://172.16.0.1/",
			"file:///etc/passwd",
		]) {
			expect(() => assertPublicUrl(url)).toThrow();
		}
	});
});

describe("stripHtml", () => {
	it("removes tags, scripts and decodes entities", () => {
		const text = stripHtml(
			"<h1>Hello</h1><script>alert(1)</script><p>a &amp; b</p>",
		);
		expect(text).toBe("Hello a & b");
	});
});

describe("braveSearch", () => {
	it("formats results and strips markup", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					web: {
						results: [
							{ title: "<b>One</b>", url: "https://a.test", description: "A &amp; B" },
						],
					},
				}),
			})),
		);
		const out = await braveSearch(env, "sahayi", 3);
		expect(out).toContain("One");
		expect(out).toContain("https://a.test");
		expect(out).toContain("A & B");
	});

	it("reports missing key", async () => {
		const out = await braveSearch({} as AppEnv, "sahayi", 3);
		expect(out).toContain("BRAVE_API_KEY");
	});
});

describe("fetchPage", () => {
	it("fetches and strips html", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				headers: { get: () => "text/html; charset=utf-8" },
				text: async () => "<h1>Title</h1><p>Body</p>",
			})),
		);
		const out = await fetchPage("https://example.com");
		expect(out).toBe("Title Body");
	});
});
