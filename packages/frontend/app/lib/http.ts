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

export async function httpFetch(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const f = await supported;
	return f(input, init);
}
