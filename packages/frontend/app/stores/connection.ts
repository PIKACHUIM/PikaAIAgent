import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Sub2ApiKey } from "~/lib/provider";

export type ConnectionMode = "sahayi" | "local" | "sub2api";

export interface Sub2ApiState {
	accessToken: string;
	refreshToken?: string;
	email?: string;
	keys: Sub2ApiKey[];
	selectedKeyId?: string;
}

export interface ConnectionProfile {
	id: string;
	mode: ConnectionMode;
	label: string;
	baseUrl: string;
	/** local 模式直连的 API Key */
	apiKey?: string;
	sub2api?: Sub2ApiState;
	createdAt: string;
}

interface ConnectionStore {
	profiles: ConnectionProfile[];
	activeId: string | null;
	setActive: (id: string | null) => void;
	upsert: (profile: ConnectionProfile) => void;
	update: (id: string, patch: Partial<ConnectionProfile>) => void;
	remove: (id: string) => void;
	active: () => ConnectionProfile | null;
}

export const useConnectionStore = create<ConnectionStore>()(
	persist(
		(set, get) => ({
			profiles: [],
			activeId: null,
			setActive: (id) => set({ activeId: id }),
			upsert: (profile) =>
				set((state) => {
					const exists = state.profiles.some((p) => p.id === profile.id);
					return {
						profiles: exists
							? state.profiles.map((p) => (p.id === profile.id ? profile : p))
							: [...state.profiles, profile],
						activeId: state.activeId ?? profile.id,
					};
				}),
			update: (id, patch) =>
				set((state) => ({
					profiles: state.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)),
				})),
			remove: (id) =>
				set((state) => ({
					profiles: state.profiles.filter((p) => p.id !== id),
					activeId: state.activeId === id ? null : state.activeId,
				})),
			active: () => {
				const { profiles, activeId } = get();
				return profiles.find((p) => p.id === activeId) ?? null;
			},
		}),
		{ name: "connection-storage" },
	),
);

export function newProfileId(): string {
	return `conn_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
