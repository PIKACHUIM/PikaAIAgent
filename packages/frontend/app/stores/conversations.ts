import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Conversation } from "~/types";

interface ConversationsState {
	conversations: Conversation[];
	setConversations: (conversations: Conversation[]) => void;
	addConversation: (conversation: Conversation) => void;
	removeConversation: (conversationId: string) => void;
	renameConversation: (conversationId: string, newTitle: string) => void;
	clear: () => void;
}

/**
 * 会话列表缓存。
 *
 * 会持久化到 localStorage：免登录（本地 API / sub2api）模式下没有云端存储，
 * 会话与消息完全依赖本地，刷新页面后需要能恢复。登录 Sahayi 云端时会清空，
 * 避免不同账号之间串数据。
 */
export const useConversationsStore = create<ConversationsState>()(
	persist(
		(set) => ({
			conversations: [],
			setConversations: (conversations: Conversation[]) => set({ conversations }),
			addConversation: (conversation: Conversation) =>
				set((state) => {
					const exists = state.conversations.some(
						(c) => c.id === conversation.id,
					);
					return {
						conversations: exists
							? state.conversations.map((c) =>
									c.id === conversation.id ? conversation : c,
								)
							: [conversation, ...state.conversations],
					};
				}),
			removeConversation: (conversationId: string) =>
				set((state) => ({
					conversations: state.conversations.filter(
						(c) => c.id !== conversationId,
					),
				})),
			renameConversation: (conversationId: string, newTitle: string) =>
				set((state) => ({
					conversations: state.conversations.map((c) =>
						c.id === conversationId ? { ...c, title: newTitle } : c,
					),
				})),
			clear: () => set({ conversations: [] }),
		}),
		{ name: "conversations-storage" },
	),
);
