import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Message } from "~/types";

interface MessagesState {
	messagesMap: Record<string, Message[]>;
	setMessages: (conversationId: string, messages: Message[]) => void;
	addMessage: (conversationId: string, message: Message) => void;
	addMessages: (conversationId: string, messages: Message[]) => void;
	removeMessage: (conversationId: string, messageId: string) => void;
	clearConversation: (conversationId: string) => void;
	clear: () => void;
}

/**
 * 消息缓存。免登录模式下这是唯一的消息存储（无云端），因此需要持久化。
 * 登录 / 退出 Sahayi 云端时统一清空。
 */
export const useMessagesStore = create<MessagesState>()(
	persist(
		(set) => ({
			messagesMap: {},
			setMessages: (conversationId: string, messages: Message[]) =>
				set((state) => ({
					messagesMap: {
						...state.messagesMap,
						[conversationId]: messages,
					},
				})),
			addMessage: (conversationId: string, message: Message) =>
				set((state) => ({
					messagesMap: {
						...state.messagesMap,
						[conversationId]: [
							...(state.messagesMap[conversationId] || []),
							message,
						],
					},
				})),
			addMessages: (conversationId: string, messages: Message[]) =>
				set((state) => ({
					messagesMap: {
						...state.messagesMap,
						[conversationId]: [
							...(state.messagesMap[conversationId] || []),
							...messages,
						],
					},
				})),
			removeMessage: (conversationId: string, messageId: string) =>
				set((state) => ({
					messagesMap: {
						...state.messagesMap,
						[conversationId]: (
							state.messagesMap[conversationId] || []
						).filter((m) => m.id !== messageId),
					},
				})),
			clearConversation: (conversationId: string) =>
				set((state) => {
					const next = { ...state.messagesMap };
					delete next[conversationId];
					return { messagesMap: next };
				}),
			clear: () => set({ messagesMap: {} }),
		}),
		{ name: "messages-storage" },
	),
);
