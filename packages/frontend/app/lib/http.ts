/**
 * 统一 fetch：Tauri 环境使用 plugin-http 绕过 CORS，浏览器使用原生 fetch
 */

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const supported: Promise<FetchLike> = (async () => {
	if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
		try {
			const mod = await import("@tauri-apps/plugin-http");
			return mod.fetch as unknown as FetchLike;
		} catch {
			return globalThis.fetch.bind(globalThis) as FetchLike;
		}
	}
	return globalThis.fetch.bind(globalThis) as FetchLike;
})();

/**
 * Tauri 插件（invoke）失败时抛出的是纯字符串而非 Error，
 * 直接读 error.message 会得到 undefined，这里统一成可读的 Error。
 */
export function toError(error: unknown, fallback = "网络请求失败"): Error {
	if (error instanceof Error) return error;
	if (typeof error === "string" && error.trim()) return new Error(error.trim());
	if (error && typeof error === "object") {
		const maybe = error as { message?: unknown; error?: unknown; cause?: unknown };
		const message =
			typeof maybe.message === "string"
				? maybe.message
				: typeof maybe.error === "string"
					? maybe.error
					: "";
		if (message.trim()) return new Error(message.trim());
		try {
			const text = JSON.stringify(error);
			if (text && text !== "{}") return new Error(text);
		} catch {
			/* 循环引用等情况忽略 */
		}
	}
	return new Error(fallback);
}

function targetOf(input: RequestInfo | URL): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

export async function httpFetch(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const f = await supported;
	try {
		return await f(input, init);
	} catch (error) {
		throw toError(error, `无法连接 ${targetOf(input)}`);
	}
}
