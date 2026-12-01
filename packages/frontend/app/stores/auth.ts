import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { User } from "~/types";

interface AuthState {
	user: User | null;
	token: string | null;
	refreshToken: string | null;
	signIn: (token: string, refreshToken: string, user: User) => void;
	updateToken: (token: string, refreshToken: string) => void;
	updateUser: (user: User) => void;
	signOut: () => void;
}

export const useAuthStore = create<AuthState>()(
	persist(
		(set) => ({
			user: null,
			token: null,
			refreshToken: null,
			signIn: (token: string, refreshToken: string, user: User) => {
				set({ token, refreshToken, user });
			},
			updateToken: (token: string, refreshToken: string) => {
				set({ token, refreshToken });
			},
			updateUser: (user: User) => set({ user }),
			signOut: () => {
				set({ token: null, refreshToken: null, user: null });
			},
		}),
		{
			name: "auth-storage",
		},
	),
);
