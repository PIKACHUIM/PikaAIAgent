import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function sseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

async function loadProvider() {
	vi.resetModules();
	return await import("./provider");
}

const calls: FetchArgs[] = [];

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
	const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input.toString();
		calls.push([input, init]);
		return handler(url, init);
	});
	vi.stubGlobal("fetch", mock);
	return mock;
}

beforeEach(() => {
	calls.length = 0;
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("listProviderModels", () => {
	it("normalizes models with pricing and inferred capabilities", async () => {
		stubFetch(() =>
			jsonResponse({
				data: [
					{
						id: "gpt-4o",
						display_name: "GPT-4o",
						pricing: { input_per_m_tokens_micros: 1000, output_per_m_tokens_micros: 2000 },
					},
					{ id: "dall-e-3" },
					{ id: "grok-video" },
				],
			}),
		);
		const { listProviderModels } = await loadProvider();
		const models = await listProviderModels({ baseUrl: "https://api.example.com/", apiKey: "sk-x" });

		expect(models).toHaveLength(3);
		expect(models[0]).toMatchObject({
			id: "gpt-4o",
			display_name: "GPT-4o",
			input_price_per_m_tokens_micros: 1000,
			output_price_per_m_tokens_micros: 2000,
		});
		expect(models[0].capabilities.chat).toBe(true);
		expect(models[1].capabilities.image).toBe(true);
		expect(models[2].capabilities.video).toBe(true);
		expect(String(calls[0][0])).toBe("https://api.example.com/v1/models");
	});
});

describe("sub2api", () => {
	it("falls back to /auth/login and unwraps a data envelope", async () => {
		let seen = 0;
		stubFetch((url) => {
			seen++;
			if (url.endsWith("/api/v1/auth/login")) {
				return jsonResponse({ error: "not found" }, 404);
			}
			return jsonResponse({
				data: {
					access_token: "tok-123",
					refresh_token: "ref-456",
					user: { id: "u1", email: "a@b.c" },
				},
			});
		});
		const { sub2apiLogin } = await loadProvider();
		const session = await sub2apiLogin({
			baseUrl: "https://sub.example.com",
			email: "a@b.c",
			password: "p",
		});

		expect(seen).toBe(2);
		expect(session).toEqual({
			accessToken: "tok-123",
			refreshToken: "ref-456",
			user: { id: "u1", email: "a@b.c" },
		});
		expect(String(calls[1][0])).toBe("https://sub.example.com/auth/login");
	});

	it("surfaces the upstream error when both endpoints fail", async () => {
		stubFetch(() => jsonResponse({ message: "账号或密码错误" }, 401));
		const { sub2apiLogin } = await loadProvider();
		await expect(
			sub2apiLogin({ baseUrl: "https://sub.example.com", email: "a@b.c", password: "bad" }),
		).rejects.toThrow("账号或密码错误");
	});

	it("normalizes key lists from arrays and paginated envelopes", async () => {
		let call = 0;
		stubFetch(() => {
			call++;
			return call === 1
				? jsonResponse({ data: [{ id: "k1", api_key: "sk-1" }] })
				: jsonResponse([{ id: "k2", name: "second", key: "sk-2" }]);
		});
		const { sub2apiListKeys } = await loadProvider();

		const first = await sub2apiListKeys({ baseUrl: "https://sub.example.com", accessToken: "t" });
		expect(first).toEqual([
			{ id: "k1", name: "k1", key: "sk-1", status: undefined, groupId: undefined },
		]);
		expect(String(calls[0][0])).toBe("https://sub.example.com/api/v1/keys?page=1&page_size=100");

		const second = await sub2apiListKeys({ baseUrl: "https://sub.example.com", accessToken: "t" });
		expect(second).toEqual([
			{ id: "k2", name: "second", key: "sk-2", status: undefined, groupId: undefined },
		]);
	});
});

describe("streamProviderChat", () => {
	it("yields deltas across chunk boundaries and ignores [DONE]", async () => {
		const raw =
			'data: {"choices":[{"delta":{"content":"你"}}]}\n\n' +
			'data: {"choices":[{"delta":{"content":"好"}}]}\n\n' +
			"data: [DONE]\n\n";
		const mid = Math.floor(raw.length / 2);
		stubFetch(() => sseResponse([raw.slice(0, mid), raw.slice(mid)]));
		const { streamProviderChat } = await loadProvider();

		const parts: string[] = [];
		for await (const piece of streamProviderChat({
			baseUrl: "https://api.example.com/v1",
			apiKey: "sk-x",
			model: "gpt-4o",
			messages: [{ role: "user", content: "hi" }],
		})) {
			parts.push(piece);
		}

		expect(parts.join("")).toBe("你好");
		const body = JSON.parse(String(calls[0][1]?.body)) as { stream?: boolean; model?: string };
		expect(body.stream).toBe(true);
		expect(body.model).toBe("gpt-4o");
	});

	it("throws the upstream error message on non-2xx", async () => {
		stubFetch(() => jsonResponse({ error: { message: "余额不足" } }, 402));
		const { streamProviderChat } = await loadProvider();
		const iterator = streamProviderChat({
			baseUrl: "https://api.example.com/v1",
			apiKey: "sk-x",
			model: "gpt-4o",
			messages: [],
		});
		await expect(iterator.next()).rejects.toThrow("余额不足");
	});
});

describe("providerGenerateImage", () => {
	it("returns b64 payloads as data URLs", async () => {
		stubFetch(() =>
			jsonResponse({ data: [{ b64_json: "AAA" }, { url: "https://cdn.example.com/a.png" }] }),
		);
		const { providerGenerateImage } = await loadProvider();
		const urls = await providerGenerateImage({
			baseUrl: "https://api.example.com",
			apiKey: "sk-x",
			model: "dall-e-3",
			prompt: "a cat",
		});
		expect(urls).toEqual(["data:image/png;base64,AAA", "https://cdn.example.com/a.png"]);
	});
});
