import { getDisplayApiBase, request } from "./api";
import { useAuthStore } from "~/stores/auth";
export const recentEndpoint = "/api/remote/v1/recent-session";
const keys = ["device_id", "workspace_id", "runtime_id", "session_id"] as const;
export type RecentSession = Record<(typeof keys)[number], string>;
export function recentSession(value: unknown): RecentSession | null {
	if (!value || typeof value !== "object") return null;
	const obj = value as Record<string, unknown>;
	if (
		!keys.every(
			(key) =>
				typeof obj[key] === "string" &&
				/^[a-zA-Z0-9_-]{1,128}$/.test(obj[key] as string),
		)
	)
		return null;
	return Object.fromEntries(
		keys.map((key) => [key, obj[key]]),
	) as RecentSession;
}
function key(base: string, userId: string) {
	return JSON.stringify(["remote-recent-v1", base, userId]);
}
export function readRecent(base: string, userId: string) {
	try {
		return recentSession(
			JSON.parse(localStorage.getItem(key(base, userId)) ?? "null"),
		);
	} catch {
		return null;
	}
}
export async function saveRecent(
	base: string,
	userId: string,
	session: RecentSession,
) {
	if (
		getDisplayApiBase() !== base ||
		useAuthStore.getState().user?.id !== userId
	)
		return;
	try {
		localStorage.setItem(key(base, userId), JSON.stringify(session));
	} catch {}
	await request(recentEndpoint, {
		method: "PUT",
		body: JSON.stringify(session),
	});
}
export function recentLink(s: RecentSession) {
	return `/devices?${new URLSearchParams(s)}`;
}
