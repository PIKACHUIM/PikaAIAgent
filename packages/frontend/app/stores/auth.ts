import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { User } from "~/types";
import { useConversationsStore } from "~/stores/conversations";
import { useMessagesStore } from "~/stores/messages";

export type AuthMode = "sahayi" | "local" | "sub2api";

interface AuthState {
	user: User | null;
	token: string | null;
	refreshToken: string | null;
	/** 当前会话模式：Sahayi 云端账号，或本地 / sub2api 免登录 */
	mode: AuthMode;
	guest: boolean;
	signIn: (token: string, refreshToken: string, user: User) => void;
	signInGuest: (mode: Exclude<AuthMode, "sahayi">) => void;
	updateToken: (token: string, refreshToken: string) => void;
	updateUser: (user: User) => void;
	signOut: () => void;
}

function resetLocalChat(): void {
	useConversationsStore.getState().clear();
	useMessagesStore.getState().clear();
}

export const useAuthStore = create<AuthState>()(
	persist(
		(set) => ({
			user: null,
			token: null,
			refreshToken: null,
			mode: "sahayi",
			guest: false,
			signIn: (token: string, refreshToken: string, user: User) => {
				// 进入云端账号：清掉本地缓存，避免上一个账号/本地模式的会话闪现
				resetLocalChat();
				set({ token, refreshToken, user, mode: "sahayi", guest: false });
			},
			signInGuest: (mode) =>
				set((state) => {
					// 从云端账号切到免登录模式时清掉云端缓存；本地模式之间切换保留记录
					if (!state.guest && state.user) resetLocalChat();
					return {
						token: null,
						refreshToken: null,
						user: null,
						mode,
						guest: true,
					};
				}),
			updateToken: (token: string, refreshToken: string) => {
				set({ token, refreshToken });
			},
			updateUser: (user: User) => set({ user }),
			signOut: () => {
				set({
					token: null,
					refreshToken: null,
					user: null,
					mode: "sahayi",
					guest: false,
				});
			},
		}),
		{
			name: "auth-storage",
		},
	),
);
