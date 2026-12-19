import { afterEach, describe, expect, it, vi } from "vitest";
import { sendMail } from "./email";
import type { AppEnv } from "../env";

function envWith(partial: Partial<AppEnv>): AppEnv {
	return { ...(partial as AppEnv) } as AppEnv;
}

interface SentMessage {
	to: string;
	from: { email: string; name: string };
	subject: string;
	html: string;
	text: string;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("sendMail", () => {
	it("prefers the Cloudflare EMAIL binding", async () => {
		const send = vi.fn(async (_message: SentMessage): Promise<void> => undefined);
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);

		await sendMail(envWith({ EMAIL: { send }, PLUNK_API_KEY: "plunk" }), {
			to: "user@example.com",
			subject: "验证码",
			html: "<p>你的验证码是 <b>123456</b></p>",
		});

		expect(send).toHaveBeenCalledTimes(1);
		const message = send.mock.calls[0][0];
		expect(message.to).toBe("user@example.com");
		expect(message.from.email).toBe("noreply@sahayi.ai");
		expect(message.from.name).toBe("Sahayi");
		expect(message.text).toContain("你的验证码是");
		expect(message.text).not.toContain("<b>");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("falls back to Plunk when the EMAIL binding fails", async () => {
		const send = vi.fn(async (_message: SentMessage): Promise<void> => {
			throw new Error("binding error");
		});
		const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
		vi.stubGlobal("fetch", fetchSpy);
		vi.spyOn(console, "error").mockImplementation(() => undefined);

		await sendMail(envWith({ EMAIL: { send }, PLUNK_API_KEY: "plunk-key" }), {
			to: "user@example.com",
			subject: "验证码",
			html: "<p>code</p>",
		});

		expect(send).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.useplunk.com/v1/send");
		expect((init.headers as Record<string, string>).authorization).toBe("Bearer plunk-key");
	});

	it("only logs when no provider is configured", async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

		await sendMail(envWith({}), { to: "user@example.com", subject: "验证码", html: "<p>code</p>" });

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledTimes(1);
	});
});
