/**
 * 前端 API 门面：保持与既有组件调用方式一致，底层走 REST/SSE
 */

import {
	api,
	configureAuth,
	type ApiConversation,
	type ApiFile,
	type ApiMessage,
	type ApiUser,
	type TokenResponse,
	streamPost,
} from "~/lib/api";
import { Feature } from "~/enums";
import { useAuthStore } from "~/stores/auth";
import { useModelsStore } from "~/stores/models";
import { useConversationsStore } from "~/stores/conversations";
import { useMessagesStore } from "~/stores/messages";
import { useConnectionStore, type ConnectionProfile } from "~/stores/connection";
import {
	listProviderModels,
	providerGenerateImage,
	streamProviderChat,
} from "~/lib/provider";
import { setApiBase, getDisplayApiBase } from "~/lib/api";
import type {
	ChatFile,
	Conversation,
	File,
	Message,
	SearchResult,
	StreamChatCompletionRequest,
	User,
} from "~/types";

/* ------------------------------ 状态桥接 ------------------------------ */

configureAuth({
	provider: () => {
		const { token, refreshToken } = useAuthStore.getState();
		return { access: token, refresh: refreshToken };
	},
	onTokens: (state) => {
		const current = useAuthStore.getState();
		if (state.access && state.refresh) {
			current.updateToken(state.access, state.refresh);
		}
	},
	onLogout: () => {
		// 免登录模式没有云端会话，接口 401 不应把用户踢出本地模式
		if (useAuthStore.getState().guest) return;
		useAuthStore.getState().signOut();
		if (
			typeof window !== "undefined" &&
			!window.location.pathname.startsWith("/signin")
		) {
			window.location.href = "/signin";
		}
	},
});

function syncApiBase(): void {
	const conn = useConnectionStore.getState().active();
	if (conn?.mode === "sahayi" && conn.baseUrl) setApiBase(conn.baseUrl);
}

if (typeof window !== "undefined") {
	syncApiBase();
	useConnectionStore.subscribe(syncApiBase);
}

/** 取第三方配置里的可用 Key */
function providerKey(profile: ConnectionProfile): string | null {
	if (profile.mode === "local") return profile.apiKey ?? null;
	if (profile.mode === "sub2api") {
		const s = profile.sub2api;
		if (!s) return null;
		const selected = s.keys.find((k) => k.id === s.selectedKeyId) ?? s.keys[0];
		return selected?.key ?? null;
	}
	return null;
}

/** 第三方模式下从上游刷新模型列表 */
export async function refreshProviderModels(profile?: ConnectionProfile | null): Promise<void> {
	const conn = profile ?? useConnectionStore.getState().active();
	if (!conn || conn.mode === "sahayi") return;
	const key = providerKey(conn);
	if (!key) return;
	const models = await listProviderModels({ baseUrl: conn.baseUrl, apiKey: key });
	useModelsStore.getState().setModels(models);
}

export function mapUser(u: ApiUser): User {
	return {
		id: u.id,
		email: u.email,
		username: u.username,
		avatar: u.avatar ?? "",
		role: u.role,
		status: u.status,
		groupId: u.group_id,
		balanceMicros: u.balance_micros,
		emailVerified: u.email_verified,
		createdAt: u.created_at,
	};
}

export function mapConversation(c: ApiConversation): Conversation {
	return {
		id: c.id,
		userId: c.user_id,
		title: c.title,
		starred: Boolean(c.starred),
		createdAt: c.created_at,
		updatedAt: c.updated_at,
	};
}

function safeParse<T>(raw: string | null, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function mapMessage(m: ApiMessage): Message {
	return {
		id: m.id,
		userId: m.user_id,
		conversationId: m.conversation_id,
		role: m.role,
		message: m.message,
		model: m.model ?? undefined,
		files: safeParse<ChatFile[]>(m.files, []),
		generatedImageUrls: safeParse<string[]>(m.generated_image_urls, []),
		searchResults: safeParse<SearchResult[]>(m.search_results, []),
		createdAt: m.created_at,
		updatedAt: m.updated_at,
	};
}

export function mapFile(f: ApiFile): File {
	return {
		id: f.id,
		url: f.url,
		fileName: f.file_name,
		mimeType: f.mime_type,
		size: f.size,
		userId: "",
		createdAt: new Date().toISOString(),
	};
}

export interface AuthResult {
	accessToken: string;
	refreshToken: string;
	user: User;
}

function applyTokens(res: TokenResponse): AuthResult {
	const user = mapUser(res.user);
	useAuthStore.getState().signIn(res.access_token, res.refresh_token, user);
	return {
		accessToken: res.access_token,
		refreshToken: res.refresh_token,
		user,
	};
}

/* ------------------------------- 聊天 ------------------------------- */

export interface StreamChunk {
	message?: string;
	generatedImageUrls?: string[];
	searchResults?: SearchResult[];
	runningFeature?: number;
}

/** 免登录模式（本地 API / sub2api）：没有云端账号，数据全部落在本地 store */
export function isLocalMode(): boolean {
	return useAuthStore.getState().guest;
}

function newLocalConversation(title?: string): Conversation {
	const now = new Date().toISOString();
	return {
		id: crypto.randomUUID(),
		userId: "local",
		title: title?.trim().slice(0, 40) || "新对话",
		starred: false,
		createdAt: now,
		updatedAt: now,
	};
}

export const chatClient = {
	async listConversations(_args: Record<string, never> = {}) {
		if (isLocalMode()) {
			return { conversations: useConversationsStore.getState().conversations };
		}
		const res = await api.listConversations();
		return { conversations: res.conversations.map(mapConversation) };
	},

	async createConversation(args: { initialMessage?: string }) {
		if (isLocalMode()) {
			// 由调用方（home）加入 store，避免重复插入
			return { conversation: newLocalConversation(args.initialMessage) };
		}
		const title = args.initialMessage?.slice(0, 40);
		const res = await api.createConversation(title);
		return { conversation: mapConversation(res.conversation) };
	},

	async listMessages(args: { conversationId: string }) {
		if (isLocalMode()) {
			return {
				messages: useMessagesStore.getState().messagesMap[args.conversationId] ?? [],
			};
		}
		const res = await api.getConversation(args.conversationId);
		return { messages: res.messages.map(mapMessage) };
	},

	async updateConversation(args: {
		conversationId: string;
		title?: string;
		starred?: boolean;
		conversation?: unknown;
	}) {
		if (isLocalMode()) {
			const list = useConversationsStore.getState().conversations;
			const existing = list.find((c) => c.id === args.conversationId);
			if (!existing) throw new Error("对话不存在");
			const updated: Conversation = {
				...existing,
				title: args.title ?? existing.title,
				starred: args.starred ?? existing.starred,
				updatedAt: new Date().toISOString(),
			};
			useConversationsStore
				.getState()
				.setConversations(list.map((c) => (c.id === updated.id ? updated : c)));
			return { conversation: updated };
		}
		const res = await api.patchConversation(args.conversationId, {
			title: args.title,
			starred: args.starred,
		});
		return { conversation: mapConversation(res.conversation) };
	},

	async deleteConversation(args: { conversationId: string }) {
		if (isLocalMode()) {
			useConversationsStore.getState().removeConversation(args.conversationId);
			useMessagesStore.getState().clearConversation(args.conversationId);
			return { ok: true };
		}
		return api.deleteConversation(args.conversationId);
	},

	async deleteMessage(args: { messageId: string }) {
		if (isLocalMode()) {
			const map = useMessagesStore.getState().messagesMap;
			for (const [conversationId, messages] of Object.entries(map)) {
				if (messages.some((m) => m.id === args.messageId)) {
					useMessagesStore
						.getState()
						.removeMessage(conversationId, args.messageId);
					break;
				}
			}
			return { ok: true };
		}
		return api.deleteMessage(args.messageId);
	},

	/** SSE 流式对话；Sahayi 模式走云端网关，第三方模式直连上游 */
	async *streamChatCompletion(
		req: StreamChatCompletionRequest,
		opts?: { signal?: AbortSignal },
	): AsyncGenerator<StreamChunk> {
		const conn = useConnectionStore.getState().active();
		const useProvider = Boolean(conn && conn.mode !== "sahayi") && Boolean(providerKey(conn!));
		const wantsImage = req.features?.includes(Feature.GENERATE_IMAGE);

		if (!useProvider && isLocalMode()) {
			throw new Error(
				"免登录模式还没有可用的 API 配置，请在「设置 → 连接设置」中填写接口地址与密钥",
			);
		}

		if (useProvider) {
			const profile = conn!;
			const key = providerKey(profile)!;
			const models = useModelsStore.getState().models;
			// 只有选中的是纯图像模型时才走生图；聊天模型即便开了工具开关也按对话处理
			const preferred = req.model ?? useModelsStore.getState().selectedModel;
			const preferredInfo = preferred
				? models.find((m) => m.name === preferred)
				: undefined;
			const imageOnly =
				Boolean(preferredInfo?.capabilities?.image) &&
				!preferredInfo?.capabilities?.chat;
			if (wantsImage && imageOnly) {
				const imageModel = preferredInfo!.name;
				yield { message: "正在生成图片，请稍候…", runningFeature: Feature.GENERATE_IMAGE };
				const urls = await providerGenerateImage({
					baseUrl: profile.baseUrl,
					apiKey: key,
					model: imageModel,
					prompt: req.message,
				});
				yield { generatedImageUrls: urls, runningFeature: Feature.UNSPECIFIED };
				return;
			}
			const model =
				req.model ??
				useModelsStore.getState().selectedModel ??
				models.find((m) => m.capabilities?.chat)?.name;
			if (!model) throw new Error("第三方服务没有可用模型，请先在连接设置中刷新模型");
			const history =
				useMessagesStore.getState().messagesMap[req.conversationId] ?? [];
			const messages = [
				...history.map((m) => ({ role: m.role, content: m.message })),
				{ role: "user", content: req.message },
			];
			for await (const text of streamProviderChat({
				baseUrl: profile.baseUrl,
				apiKey: key,
				model,
				messages,
				signal: opts?.signal,
			})) {
				yield { message: text };
			}
			yield { runningFeature: Feature.UNSPECIFIED };
			return;
		}

		if (wantsImage) {
			const models = useModelsStore.getState().models;
			const imageModel =
				models.find((m) => m.capabilities?.image)?.name ?? "gpt-image-1";
			yield { message: "正在生成图片，请稍候…", runningFeature: Feature.GENERATE_IMAGE };
			const res = await api.generateImage({
				model: imageModel,
				prompt: req.message,
				n: 1,
			});
			yield {
				generatedImageUrls: res.data.map((d) => d.url),
				runningFeature: Feature.UNSPECIFIED,
			};
			return;
		}

		const model =
			req.model ??
			useModelsStore.getState().selectedModel ??
			useModelsStore.getState().models.find((m) => m.capabilities?.chat)?.name;
		if (!model) throw new Error("没有可用模型，请联系管理员在后台配置模型与渠道");

		const res = await streamPost(
			"/api/chat/completions",
			{
				conversation_id:
					req.conversationId === "default" ? undefined : req.conversationId,
				message: req.message,
				model,
				files: req.files?.length ? req.files : undefined,
			},
			opts?.signal,
		);

		const reader = res.body?.getReader();
		if (!reader) throw new Error("响应流不可用");
		const decoder = new TextDecoder();
		let buffer = "";

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const parts = buffer.split("\n\n");
			buffer = parts.pop() ?? "";
			for (const part of parts) {
				const line = part.split("\n").find((l) => l.startsWith("data:"));
				if (!line) continue;
				const payload = line.slice(5).trim();
				if (!payload || payload === "[DONE]") continue;
				try {
					const evt = JSON.parse(payload) as { type?: string; text?: string };
					if (evt.type === "delta" && evt.text) yield { message: evt.text };
					if (evt.type === "done") yield { runningFeature: Feature.UNSPECIFIED };
				} catch {
					/* 忽略无法解析的事件 */
				}
			}
		}
	},
};

/* ------------------------------- 认证 ------------------------------- */

export const authClient = {
	async setupStatus() {
		return api.setupStatus();
	},

	/** 首次部署：创建管理员并直接登录 */
	async setupAdmin(args: {
		email: string;
		username: string;
		password: string;
		token?: string;
	}) {
		return applyTokens(await api.setup(args));
	},

	async signUp(args: { email: string; username: string; password: string }) {
		return api.signup(args);
	},

	async sendVerificationCode(args: { email: string; type: "signup" | "signin" }) {
		return api.sendCode(args);
	},

	async verifyAccount(args: { email: string; code: string }) {
		return applyTokens(await api.verify(args));
	},

	async signInWithEmailPassword(args: { email: string; password: string }) {
		return applyTokens(await api.signin(args));
	},

	async signInWithEmailCode(args: { email: string; code: string }) {
		return applyTokens(await api.signinCode(args));
	},

	async refreshToken(args: { refreshToken: string }) {
		return applyTokens(await api.refresh(args.refreshToken));
	},

	async signOut(args: { refreshToken?: string | null } = {}) {
		try {
			await api.signout(args.refreshToken ?? null);
		} finally {
			useAuthStore.getState().signOut();
		}
		return { ok: true };
	},

	async getLoginQrCode(_args: Record<string, never> = {}) {
		const res = await api.qrCreate();
		// 二维码内容指向浏览器授权页：手机扫码后用已登录的网页确认，APP 再消费换取 token
		const base = getDisplayApiBase().replace(/\/+$/, "");
		const qrUrl = `${base}/qr?c=${encodeURIComponent(res.content)}`;
		return {
			qrCodeId: res.content,
			content: res.content,
			qrUrl,
			expiresIn: res.expires_in,
		};
	},

	async checkQrCodeLoginStatus(args: { qrCodeId?: string; content?: string }) {
		const id = args.qrCodeId ?? args.content ?? "";
		const res = await api.qrStatus(id);
		if (res.status === "CONFIRMED") {
			const tokens = applyTokens(await api.qrConsume(id));
			return {
				status: res.status,
				accessToken: tokens.accessToken,
				refreshToken: tokens.refreshToken,
				user: tokens.user,
			};
		}
		return {
			status: res.status,
			accessToken: undefined as string | undefined,
			refreshToken: undefined as string | undefined,
			user: undefined as User | undefined,
		};
	},

	async confirmQrCodeLogin(args: { qrCodeId?: string; content?: string }) {
		return api.qrConfirm(args.qrCodeId ?? args.content ?? "");
	},

	async scanQrCode(args: { qrCodeId?: string; content?: string }) {
		return api.qrConfirm(args.qrCodeId ?? args.content ?? "");
	},

	async consumeQrCodeLogin(args: { qrCodeId?: string; content?: string }) {
		return applyTokens(await api.qrConsume(args.qrCodeId ?? args.content ?? ""));
	},
};

/* ------------------------------- 文件 ------------------------------- */

export const fileClient = {
	async uploadFile(args: {
		fileName: string;
		mimeType: string;
		content: Uint8Array;
	}) {
		const blob = new Blob([new Uint8Array(args.content)], {
			type: args.mimeType,
		});
		const file = new File([blob], args.fileName, { type: args.mimeType });
		const res = await api.upload(file, args.fileName, args.mimeType);
		return { file: mapFile(res) };
	},

	async listFiles(_args: Record<string, never> = {}) {
		return { files: [] as File[] };
	},
};

export { api };
