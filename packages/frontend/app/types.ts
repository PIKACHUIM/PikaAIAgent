export interface User {
	id: string;
	email: string;
	username: string;
	avatar: string;
	role: "user" | "admin";
	status: "active" | "suspended" | "banned";
	groupId: string | null;
	balanceMicros: number;
	emailVerified: boolean;
	createdAt: string;
}

export interface ChatFile {
	url: string;
	mimeType: string;
	fileName: string;
}

export interface SearchResult {
	title: string;
	url: string;
	metaUrl?: { favicon?: string; title?: string; description?: string };
	snippet?: string;
}

export interface Message {
	id: string;
	userId: string;
	conversationId: string;
	role: "user" | "assistant" | string;
	message: string;
	model?: string;
	files: ChatFile[];
	generatedImageUrls: string[];
	searchResults: SearchResult[];
	createdAt: string;
	updatedAt: string;
}

export interface Conversation {
	id: string;
	userId: string;
	title: string;
	starred: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface File {
	id: string;
	url: string;
	fileName: string;
	mimeType: string;
	size: number;
	userId: string;
	createdAt: string;
}

export interface StreamChatCompletionRequest {
	conversationId: string;
	message: string;
	features: number[];
	files: ChatFile[];
	model?: string;
}

export interface ModelInfo {
	id: string;
	name: string;
	display_name: string;
	capabilities: Record<string, boolean>;
	rate_multiplier: number;
	input_price_per_m_tokens_micros: number;
	output_price_per_m_tokens_micros: number;
	per_request_price_micros: number | null;
}
