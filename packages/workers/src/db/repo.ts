/**
 * 数据仓库层：所有表访问入口（Kysely，D1/PostgreSQL 通用）
 */

import { type Kysely, sql } from "kysely";
import type {
	ApiKey,
	Project,
	Channel,
	Conversation,
	Database,
	FileRow,
	Group,
	LedgerEntry,
	Message,
	AgentRun,
	AgentTeam,
	Automation,
	McpServer,
	Memory,
	Note,
	MemoryVersion,
	PaymentOrder,
	MediaJob,
	Model,
	Plan,
	QrCodeLogin,
	RedeemCode,
	Rule,
	RefreshToken,
	Setting,
	Skill,
	Task,
	Workspace,
	WorkspaceFile,
	Subscription,
	UsageLog,
	User,
	VerificationCode,
} from "./types";

const now = () => new Date().toISOString();
const uid = (prefix: string) =>
	`${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export class Repo {
	constructor(private db: Kysely<Database>) {}

	/* ------------------------------- 用户 ------------------------------- */

	users = {
		findById: async (id: string): Promise<User | null> =>
			(await this.db.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		findByEmail: async (email: string): Promise<User | null> =>
			(await this.db
				.selectFrom("users")
				.selectAll()
				.where("email", "=", email.toLowerCase())
				.executeTakeFirst()) ?? null,

		findByUsername: async (username: string): Promise<User | null> =>
			(await this.db
				.selectFrom("users")
				.selectAll()
				.where("username", "=", username)
				.executeTakeFirst()) ?? null,

		count: async (): Promise<number> => {
			const row = await this.db
				.selectFrom("users")
				.select((eb) => eb.fn.count<number>("id").as("c"))
				.executeTakeFirst();
			return Number(row?.c ?? 0);
		},

		create: async (data: {
			email: string;
			username: string;
			password: string;
			role?: "user" | "admin";
			group_id?: string | null;
			balance_micros?: number;
			email_verified_at?: string | null;
		}): Promise<User> => {
			const ts = now();
			return this.db
				.insertInto("users")
				.values({
					id: uid("usr"),
					email: data.email.toLowerCase(),
					username: data.username,
					password: data.password,
					avatar: "",
					email_verified_at: data.email_verified_at ?? null,
					role: data.role ?? "user",
					status: "active",
					group_id: data.group_id ?? "default",
					balance_micros: data.balance_micros ?? 0,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<User>): Promise<User> =>
			this.db
				.updateTable("users")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		adjustBalance: async (id: string, deltaMicros: number): Promise<User> =>
			this.db
				.updateTable("users")
				.set({
					balance_micros: sql<number>`balance_micros + ${deltaMicros}`,
					updated_at: now(),
				})
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		list: async (opts?: {
			limit?: number;
			offset?: number;
			role?: string;
			status?: string;
			keyword?: string;
		}): Promise<User[]> => {
			let q = this.db.selectFrom("users").selectAll();
			if (opts?.role) q = q.where("role", "=", opts.role as User["role"]);
			if (opts?.status) q = q.where("status", "=", opts.status as User["status"]);
			if (opts?.keyword) {
				const kw = `%${opts.keyword.toLowerCase()}%`;
				q = q.where((eb) =>
					eb.or([eb("email", "like", kw), eb("username", "like", kw)]),
				);
			}
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.orderBy("created_at", "desc").execute();
		},

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("users").where("id", "=", id).execute();
		},
	};

	/* ----------------------------- 会话/消息 ----------------------------- */

	conversations = {
		findById: async (id: string): Promise<Conversation | null> =>
			(await this.db
				.selectFrom("conversations")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			user_id: string;
			title?: string;
			starred?: number;
			workspace_id?: string | null;
		}): Promise<Conversation> => {
			const ts = now();
			return this.db
				.insertInto("conversations")
				.values({
					id: uid("conv"),
					user_id: data.user_id,
					workspace_id: data.workspace_id ?? null,
					title: data.title ?? "",
					starred: data.starred ?? 0,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Conversation>): Promise<Conversation> =>
			this.db
				.updateTable("conversations")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		touch: async (id: string): Promise<void> => {
			await this.db
				.updateTable("conversations")
				.set({ updated_at: now() })
				.where("id", "=", id)
				.execute();
		},

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("messages").where("conversation_id", "=", id).execute();
			await this.db.deleteFrom("conversations").where("id", "=", id).execute();
		},

		listByUser: async (
			userId: string,
			opts?: { limit?: number; offset?: number },
		): Promise<Conversation[]> => {
			let q = this.db
				.selectFrom("conversations")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("updated_at", "desc");
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},

		countByUser: async (userId: string): Promise<number> => {
			const row = await this.db
				.selectFrom("conversations")
				.select((eb) => eb.fn.count<number>("id").as("c"))
				.where("user_id", "=", userId)
				.executeTakeFirst();
			return Number(row?.c ?? 0);
		},
	};

	messages = {
		findById: async (id: string): Promise<Message | null> =>
			(await this.db
				.selectFrom("messages")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			user_id: string;
			conversation_id: string;
			role: "user" | "assistant";
			message: string;
			model?: string | null;
			usage?: string | null;
			files?: string | null;
			generated_image_urls?: string | null;
			search_results?: string | null;
		}): Promise<Message> => {
			const ts = now();
			return this.db
				.insertInto("messages")
				.values({
					id: uid("msg"),
					user_id: data.user_id,
					conversation_id: data.conversation_id,
					role: data.role,
					message: data.message,
					model: data.model ?? null,
					usage: data.usage ?? null,
					files: data.files ?? null,
					generated_image_urls: data.generated_image_urls ?? null,
					search_results: data.search_results ?? null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Message>): Promise<Message> =>
			this.db
				.updateTable("messages")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("messages").where("id", "=", id).execute();
		},

		listByConversation: async (conversationId: string): Promise<Message[]> =>
			this.db
				.selectFrom("messages")
				.selectAll()
				.where("conversation_id", "=", conversationId)
				.orderBy("created_at", "asc")
				.execute(),
	};

	/* ------------------------------- 文件 ------------------------------- */

	files = {
		create: async (data: {
			url: string;
			mime_type: string;
			file_name: string;
			size: number;
			user_id: string;
		}): Promise<FileRow> => {
			const ts = now();
			return this.db
				.insertInto("files")
				.values({ id: uid("file"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findById: async (id: string): Promise<FileRow | null> =>
			(await this.db.selectFrom("files").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		listByUser: async (
			userId: string,
			opts?: { limit?: number; offset?: number },
		): Promise<FileRow[]> => {
			let q = this.db
				.selectFrom("files")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc");
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},
	};

	/* ---------------------------- 令牌/验证码 ---------------------------- */

	refreshTokens = {
		create: async (data: {
			user_id: string;
			token: string;
			expires_at: string;
			device_info?: string | null;
		}): Promise<RefreshToken> => {
			const ts = now();
			return this.db
				.insertInto("refresh_tokens")
				.values({ id: uid("rt"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findByToken: async (token: string): Promise<RefreshToken | null> =>
			(await this.db
				.selectFrom("refresh_tokens")
				.selectAll()
				.where("token", "=", token)
				.executeTakeFirst()) ?? null,

		delete: async (token: string): Promise<void> => {
			await this.db.deleteFrom("refresh_tokens").where("token", "=", token).execute();
		},

		deleteByUser: async (userId: string): Promise<void> => {
			await this.db.deleteFrom("refresh_tokens").where("user_id", "=", userId).execute();
		},

		deleteExpired: async (): Promise<void> => {
			await this.db
				.deleteFrom("refresh_tokens")
				.where("expires_at", "<", now())
				.execute();
		},
	};

	verificationCodes = {
		create: async (data: {
			code: string;
			type: "signup" | "signin" | "reset";
			email: string;
			expires_at: string;
		}): Promise<VerificationCode> => {
			const ts = now();
			return this.db
				.insertInto("verification_codes")
				.values({ id: uid("vc"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findValid: async (
			email: string,
			code: string,
			type: "signup" | "signin" | "reset",
		): Promise<VerificationCode | null> =>
			(await this.db
				.selectFrom("verification_codes")
				.selectAll()
				.where("email", "=", email.toLowerCase())
				.where("code", "=", code)
				.where("type", "=", type)
				.where("used_at", "is", null)
				.where("expires_at", ">", now())
				.executeTakeFirst()) ?? null,

		markUsed: async (id: string): Promise<void> => {
			await this.db
				.updateTable("verification_codes")
				.set({ used_at: now(), updated_at: now() })
				.where("id", "=", id)
				.execute();
		},

		deleteExpired: async (): Promise<void> => {
			await this.db
				.deleteFrom("verification_codes")
				.where("expires_at", "<", now())
				.execute();
		},
	};

	qrLogins = {
		create: async (data: { content: string; expires_at: string }): Promise<QrCodeLogin> => {
			const ts = now();
			return this.db
				.insertInto("qr_code_logins")
				.values({
					id: uid("qr"),
					status: "PENDING",
					user_id: null,
					content: data.content,
					expires_at: data.expires_at,
					scanned_at: null,
					confirmed_at: null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findByContent: async (content: string): Promise<QrCodeLogin | null> =>
			(await this.db
				.selectFrom("qr_code_logins")
				.selectAll()
				.where("content", "=", content)
				.executeTakeFirst()) ?? null,

		update: async (id: string, data: Partial<QrCodeLogin>): Promise<QrCodeLogin> =>
			this.db
				.updateTable("qr_code_logins")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		deleteExpired: async (): Promise<void> => {
			await this.db.deleteFrom("qr_code_logins").where("expires_at", "<", now()).execute();
		},
	};

	/* ------------------------------ API Key ----------------------------- */

	apiKeys = {
		create: async (data: {
			user_id: string;
			key_prefix: string;
			key_hash: string;
			name: string;
			quota_micros?: number | null;
			expires_at?: string | null;
		}): Promise<ApiKey> => {
			const ts = now();
			return this.db
				.insertInto("api_keys")
				.values({
					id: uid("key"),
					...data,
					quota_micros: data.quota_micros ?? null,
					expires_at: data.expires_at ?? null,
					status: "active",
					last_used_at: null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findQuota: async (id: string) =>
			this.db.selectFrom("api_keys")
				.select(["user_id", "status", "expires_at", "quota_micros"])
				.where("id", "=", id).executeTakeFirst(),

		findByHash: async (hash: string): Promise<ApiKey | null> =>
			(await this.db
				.selectFrom("api_keys")
				.selectAll()
				.where("key_hash", "=", hash)
				.executeTakeFirst()) ?? null,

		listByUser: async (userId: string): Promise<ApiKey[]> =>
			this.db
				.selectFrom("api_keys")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc")
				.execute(),

		listAll: async (): Promise<ApiKey[]> =>
			this.db.selectFrom("api_keys").selectAll().orderBy("created_at", "desc").execute(),

		update: async (id: string, data: Partial<ApiKey>): Promise<ApiKey> =>
			this.db
				.updateTable("api_keys")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		touch: async (id: string): Promise<void> => {
			await this.db
				.updateTable("api_keys")
				.set({ last_used_at: now() })
				.where("id", "=", id)
				.execute();
		},

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("api_keys").where("id", "=", id).execute();
		},
	};

	/* ------------------------------ 预算 ------------------------------ */

	budgetLimits = {
		list: async () => this.db.selectFrom("budget_limits").selectAll().orderBy("scope").orderBy("subject_id").execute(),
		upsert: async (data: Omit<import("./types").BudgetLimit, "updated_at">): Promise<import("./types").BudgetLimit> => {
			const row = { ...data, updated_at: now() };
			return this.db.insertInto("budget_limits").values(row).onConflict((oc) => oc.column("id").doUpdateSet(row)).returningAll().executeTakeFirstOrThrow();
		},
		delete: async (id: string): Promise<void> => { await this.db.deleteFrom("budget_limits").where("id", "=", id).execute(); },
	};

	/* ---------------------------- 渠道 / 模型 ---------------------------- */

	channels = {
		listAll: async (): Promise<Channel[]> =>
			this.db.selectFrom("channels").selectAll().orderBy("weight", "desc").execute(),

		listActive: async (): Promise<Channel[]> =>
			this.db
				.selectFrom("channels")
				.selectAll()
				.where("status", "=", "active")
				.orderBy("weight", "desc")
				.execute(),

		findById: async (id: string): Promise<Channel | null> =>
			(await this.db
				.selectFrom("channels")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: Omit<Channel, "id" | "created_at" | "updated_at">): Promise<Channel> => {
			const ts = now();
			return this.db
				.insertInto("channels")
				.values({ id: uid("ch"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Channel>): Promise<Channel> =>
			this.db
				.updateTable("channels")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("channels").where("id", "=", id).execute();
		},

		setCooldown: async (id: string, until: string | null): Promise<void> => {
			await this.db
				.updateTable("channels")
				.set({ cooldown_until: until, updated_at: now() })
				.where("id", "=", id)
				.execute();
		},
	};

	models = {
		listAll: async (onlyEnabled = false): Promise<Model[]> => {
			let q = this.db.selectFrom("models").selectAll();
			if (onlyEnabled) q = q.where("enabled", "=", 1);
			return q.orderBy("name", "asc").execute();
		},

		findByName: async (name: string): Promise<Model | null> =>
			(await this.db.selectFrom("models").selectAll().where("name", "=", name).executeTakeFirst()) ??
			null,

		findById: async (id: string): Promise<Model | null> =>
			(await this.db.selectFrom("models").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		create: async (
			data: Omit<Model, "id" | "created_at" | "updated_at">,
		): Promise<Model> => {
			const ts = now();
			return this.db
				.insertInto("models")
				.values({ id: uid("mdl"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Model>): Promise<Model> =>
			this.db
				.updateTable("models")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("models").where("id", "=", id).execute();
		},
	};

	groups = {
		listAll: async (): Promise<Group[]> =>
			this.db.selectFrom("groups").selectAll().orderBy("created_at", "asc").execute(),

		findById: async (id: string): Promise<Group | null> =>
			(await this.db.selectFrom("groups").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		upsert: async (data: {
			id?: string;
			name: string;
			rate_multiplier: number;
			available_models?: string | null;
		}): Promise<Group> => {
			const ts = now();
			if (data.id) {
				return this.db
					.updateTable("groups")
					.set({
						name: data.name,
						rate_multiplier: data.rate_multiplier,
						available_models: data.available_models ?? null,
						updated_at: ts,
					})
					.where("id", "=", data.id)
					.returningAll()
					.executeTakeFirstOrThrow();
			}
			return this.db
				.insertInto("groups")
				.values({
					id: uid("grp"),
					name: data.name,
					rate_multiplier: data.rate_multiplier,
					available_models: data.available_models ?? null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("groups").where("id", "=", id).execute();
		},
	};

	/* --------------------------- 套餐 / 订阅 ---------------------------- */

	plans = {
		listAll: async (): Promise<Plan[]> =>
			this.db.selectFrom("plans").selectAll().orderBy("price_micros", "asc").execute(),

		findById: async (id: string): Promise<Plan | null> =>
			(await this.db.selectFrom("plans").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		create: async (data: Omit<Plan, "id" | "created_at" | "updated_at">): Promise<Plan> => {
			const ts = now();
			return this.db
				.insertInto("plans")
				.values({ id: uid("plan"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Plan>): Promise<Plan> =>
			this.db
				.updateTable("plans")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("plans").where("id", "=", id).execute();
		},
	};

	subscriptions = {
		listActiveByUser: async (userId: string): Promise<Subscription[]> =>
			this.db
				.selectFrom("subscriptions")
				.selectAll()
				.where("user_id", "=", userId)
				.where("expires_at", ">", now())
				.orderBy("expires_at", "desc")
				.execute(),

		countActive: async (): Promise<number> => {
			const row = await this.db
				.selectFrom("subscriptions")
				.select((eb) => eb.fn.count<number>("id").as("c"))
				.where("expires_at", ">", now())
				.executeTakeFirst();
			return Number(row?.c ?? 0);
		},

		create: async (data: {
			user_id: string;
			plan_id: string;
			started_at: string;
			expires_at: string;
			remaining_quota_micros: number;
		}): Promise<Subscription> => {
			const ts = now();
			return this.db
				.insertInto("subscriptions")
				.values({ id: uid("sub"), ...data, created_at: ts, updated_at: ts })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		consumeQuota: async (id: string, amountMicros: number): Promise<void> => {
			await this.db
				.updateTable("subscriptions")
				.set({
					remaining_quota_micros: sql<number>`remaining_quota_micros - ${amountMicros}`,
					updated_at: now(),
				})
				.where("id", "=", id)
				.execute();
		},
	};

	redeemCodes = {
		findByCode: async (code: string): Promise<RedeemCode | null> =>
			(await this.db
				.selectFrom("redeem_codes")
				.selectAll()
				.where("code", "=", code)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			code: string;
			code_type: "quota" | "plan";
			value_micros?: number | null;
			plan_id?: string | null;
			max_uses?: number | null;
			expires_at?: string | null;
		}): Promise<RedeemCode> => {
			const ts = now();
			return this.db
				.insertInto("redeem_codes")
				.values({
					id: uid("rc"),
					code: data.code,
					code_type: data.code_type,
					value_micros: data.value_micros ?? null,
					plan_id: data.plan_id ?? null,
					max_uses: data.max_uses ?? null,
					uses: 0,
					status: "active",
					expires_at: data.expires_at ?? null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		listAll: async (): Promise<RedeemCode[]> =>
			this.db.selectFrom("redeem_codes").selectAll().orderBy("created_at", "desc").execute(),

		incrementUses: async (id: string): Promise<void> => {
			await this.db
				.updateTable("redeem_codes")
				.set({ uses: sql<number>`uses + 1`, updated_at: now() })
				.where("id", "=", id)
				.execute();
		},

		update: async (id: string, data: Partial<RedeemCode>): Promise<RedeemCode> =>
			this.db
				.updateTable("redeem_codes")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),
	};

	/* ----------------------------- 用量 / 账本 --------------------------- */

	usageLogs = {
		create: async (data: {
			user_id: string;
			api_key_id?: string | null;
			model: string;
			channel_id: string;
			request_tokens: number;
			response_tokens: number;
			cost_micros: number;
			status?: "success" | "rate_limited" | "error";
			error_message?: string | null;
			request_duration_ms?: number | null;
		}): Promise<UsageLog> =>
			this.db
				.insertInto("usage_logs")
				.values({
					id: uid("log"),
					user_id: data.user_id,
					api_key_id: data.api_key_id ?? null,
					model: data.model,
					channel_id: data.channel_id,
					request_tokens: data.request_tokens,
					response_tokens: data.response_tokens,
					cost_micros: data.cost_micros,
					status: data.status ?? "success",
					error_message: data.error_message ?? null,
					request_duration_ms: data.request_duration_ms ?? null,
					created_at: now(),
				})
				.returningAll()
				.executeTakeFirstOrThrow(),

		listByUser: async (
			userId: string,
			opts?: { limit?: number; offset?: number; since?: string },
		): Promise<UsageLog[]> => {
			let q = this.db
				.selectFrom("usage_logs")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc");
			if (opts?.since) q = q.where("created_at", ">=", opts.since);
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},

		listAll: async (opts?: { limit?: number; offset?: number }): Promise<UsageLog[]> => {
			let q = this.db.selectFrom("usage_logs").selectAll().orderBy("created_at", "desc");
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},

		aggregateByUser: async (
			userId: string,
			since?: string,
		): Promise<{
			total_cost_micros: number;
			total_request_tokens: number;
			total_response_tokens: number;
			requests: number;
		}> => {
			let q = this.db
				.selectFrom("usage_logs")
				.select((eb) => [
					eb.fn.sum<number>("cost_micros").as("cost"),
					eb.fn.sum<number>("request_tokens").as("req"),
					eb.fn.sum<number>("response_tokens").as("res"),
					eb.fn.count<number>("id").as("cnt"),
				])
				.where("user_id", "=", userId);
			if (since) q = q.where("created_at", ">=", since);
			const row = await q.executeTakeFirst();
			return {
				total_cost_micros: Number(row?.cost ?? 0),
				total_request_tokens: Number(row?.req ?? 0),
				total_response_tokens: Number(row?.res ?? 0),
				requests: Number(row?.cnt ?? 0),
			};
		},

		aggregateAll: async (): Promise<{
			total_cost_micros: number;
			requests: number;
		}> => {
			const row = await this.db
				.selectFrom("usage_logs")
				.select((eb) => [
					eb.fn.sum<number>("cost_micros").as("cost"),
					eb.fn.count<number>("id").as("cnt"),
				])
				.executeTakeFirst();
			return {
				total_cost_micros: Number(row?.cost ?? 0),
				requests: Number(row?.cnt ?? 0),
			};
		},
	};

	ledger = {
		create: async (data: {
			user_id: string;
			entry_type: "purchase" | "usage" | "refund" | "manual_adjust";
			amount_micros: number;
			balance_before_micros: number;
			balance_after_micros: number;
			reference_id?: string | null;
			notes?: string | null;
		}): Promise<LedgerEntry> =>
			this.db
				.insertInto("ledger_entries")
				.values({
					id: uid("led"),
					user_id: data.user_id,
					entry_type: data.entry_type,
					amount_micros: data.amount_micros,
					balance_before_micros: data.balance_before_micros,
					balance_after_micros: data.balance_after_micros,
					reference_id: data.reference_id ?? null,
					notes: data.notes ?? null,
					created_at: now(),
				})
				.returningAll()
				.executeTakeFirstOrThrow(),

		listByUser: async (
			userId: string,
			opts?: { limit?: number; offset?: number },
		): Promise<LedgerEntry[]> => {
			let q = this.db
				.selectFrom("ledger_entries")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc");
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},
	};

	/* ------------------------------ 媒体任务 ----------------------------- */

	mediaJobs = {
		create: async (data: {
			user_id: string;
			kind: "image" | "video";
			provider: string;
			model: string;
			prompt: string;
			params?: string | null;
			provider_task_id?: string | null;
			status?: MediaJob["status"];
			error_message?: string | null;
			cost_micros?: number;
		}): Promise<MediaJob> => {
			const ts = now();
			return this.db
				.insertInto("media_jobs")
				.values({
					id: uid("mj"),
					user_id: data.user_id,
					kind: data.kind,
					provider: data.provider,
					model: data.model,
					prompt: data.prompt,
					params: data.params ?? null,
					status: data.status ?? "queued",
					provider_task_id: data.provider_task_id ?? null,
					result_url: null,
					error_message: data.error_message ?? null,
					cost_micros: data.cost_micros ?? 0,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findById: async (id: string): Promise<MediaJob | null> =>
			(await this.db
				.selectFrom("media_jobs")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		listByUser: async (
			userId: string,
			opts?: { limit?: number; offset?: number },
		): Promise<MediaJob[]> => {
			let q = this.db
				.selectFrom("media_jobs")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc");
			if (opts?.limit) q = q.limit(opts.limit);
			if (opts?.offset) q = q.offset(opts.offset);
			return q.execute();
		},

		listPending: async (limit = 20): Promise<MediaJob[]> =>
			this.db
				.selectFrom("media_jobs")
				.selectAll()
				.where("status", "in", ["queued", "running"])
				.orderBy("created_at", "asc")
				.limit(limit)
				.execute(),

		update: async (id: string, data: Partial<MediaJob>): Promise<MediaJob> =>
			this.db
				.updateTable("media_jobs")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),
	};

	/* ------------------------- Skills / Rules / MCP ----------------------- */

	skills = {
		list: async (ownerId: string): Promise<Skill[]> =>
			this.db
				.selectFrom("skills")
				.selectAll()
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.orderBy("created_at", "desc")
				.execute(),

		listEnabled: async (ownerId: string): Promise<Skill[]> =>
			this.db
				.selectFrom("skills")
				.selectAll()
				.where("enabled", "=", 1)
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.execute(),

		findById: async (id: string): Promise<Skill | null> =>
			(await this.db.selectFrom("skills").selectAll().where("id", "=", id).executeTakeFirst()) ??
			null,

		create: async (data: {
			owner_id: string | null;
			name: string;
			description?: string;
			content: string;
			source?: string;
			enabled?: boolean;
		}): Promise<Skill> => {
			const ts = now();
			return this.db
				.insertInto("skills")
				.values({
					id: uid("skill"),
					owner_id: data.owner_id,
					name: data.name,
					description: data.description ?? "",
					content: data.content,
					source: data.source ?? "manual",
					enabled: data.enabled === false ? 0 : 1,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Skill>): Promise<Skill> =>
			this.db
				.updateTable("skills")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("skills").where("id", "=", id).execute();
		},
	};

	rules = {
		list: async (ownerId: string): Promise<Rule[]> =>
			this.db
				.selectFrom("rules")
				.selectAll()
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.orderBy("created_at", "desc")
				.execute(),

		listEnabled: async (ownerId: string): Promise<Rule[]> =>
			this.db
				.selectFrom("rules")
				.selectAll()
				.where("enabled", "=", 1)
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.execute(),

		create: async (data: {
			owner_id: string | null;
			name: string;
			content: string;
			enabled?: boolean;
		}): Promise<Rule> => {
			const ts = now();
			return this.db
				.insertInto("rules")
				.values({
					id: uid("rule"),
					owner_id: data.owner_id,
					name: data.name,
					content: data.content,
					enabled: data.enabled === false ? 0 : 1,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Rule>): Promise<Rule> =>
			this.db
				.updateTable("rules")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("rules").where("id", "=", id).execute();
		},
	};

	mcpServers = {
		list: async (ownerId: string): Promise<McpServer[]> =>
			this.db
				.selectFrom("mcp_servers")
				.selectAll()
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.orderBy("created_at", "desc")
				.execute(),

		listEnabled: async (ownerId: string): Promise<McpServer[]> =>
			this.db
				.selectFrom("mcp_servers")
				.selectAll()
				.where("enabled", "=", 1)
				.where((eb) => eb.or([eb("owner_id", "=", ownerId), eb("owner_id", "is", null)]))
				.execute(),

		findById: async (id: string): Promise<McpServer | null> =>
			(await this.db
				.selectFrom("mcp_servers")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			owner_id: string | null;
			name: string;
			url: string;
			transport?: string;
			headers?: string | null;
			enabled?: boolean;
		}): Promise<McpServer> => {
			const ts = now();
			return this.db
				.insertInto("mcp_servers")
				.values({
					id: uid("mcp"),
					owner_id: data.owner_id,
					name: data.name,
					url: data.url,
					transport: data.transport ?? "streamable-http",
					headers: data.headers ?? null,
					enabled: data.enabled === false ? 0 : 1,
					last_status: null,
					last_checked_at: null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<McpServer>): Promise<McpServer> =>
			this.db
				.updateTable("mcp_servers")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("mcp_servers").where("id", "=", id).execute();
		},
	};

	/* ------------------------------ 工作空间 ----------------------------- */

	workspaces = {
		listByUser: async (userId: string): Promise<Workspace[]> =>
			this.db
				.selectFrom("workspaces")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("updated_at", "desc")
				.execute(),

		findById: async (id: string): Promise<Workspace | null> =>
			(await this.db
				.selectFrom("workspaces")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			user_id: string;
			name: string;
			description?: string;
		}): Promise<Workspace> => {
			const ts = now();
			return this.db
				.insertInto("workspaces")
				.values({
					id: uid("ws"),
					user_id: data.user_id,
					name: data.name,
					description: data.description ?? "",
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		touch: async (id: string): Promise<void> => {
			await this.db
				.updateTable("workspaces")
				.set({ updated_at: now() })
				.where("id", "=", id)
				.execute();
		},

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("workspace_files").where("workspace_id", "=", id).execute();
			await this.db.deleteFrom("workspaces").where("id", "=", id).execute();
		},
	};

	workspaceFiles = {
		list: async (workspaceId: string): Promise<WorkspaceFile[]> =>
			this.db
				.selectFrom("workspace_files")
				.selectAll()
				.where("workspace_id", "=", workspaceId)
				.orderBy("path", "asc")
				.execute(),

		findByPath: async (
			workspaceId: string,
			path: string,
		): Promise<WorkspaceFile | null> =>
			(await this.db
				.selectFrom("workspace_files")
				.selectAll()
				.where("workspace_id", "=", workspaceId)
				.where("path", "=", path)
				.executeTakeFirst()) ?? null,

		upsert: async (data: {
			workspace_id: string;
			path: string;
			size: number;
			mime_type: string;
			storage_key: string;
		}): Promise<WorkspaceFile> => {
			const existing = await this.workspaceFiles.findByPath(data.workspace_id, data.path);
			if (existing) {
				return this.db
					.updateTable("workspace_files")
					.set({
						size: data.size,
						mime_type: data.mime_type,
						storage_key: data.storage_key,
					})
					.where("id", "=", existing.id)
					.returningAll()
					.executeTakeFirstOrThrow();
			}
			return this.db
				.insertInto("workspace_files")
				.values({ id: uid("wsf"), ...data, created_at: now() })
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		delete: async (workspaceId: string, path: string): Promise<void> => {
			await this.db
				.deleteFrom("workspace_files")
				.where("workspace_id", "=", workspaceId)
				.where("path", "=", path)
				.execute();
		},
	};

	/* ------------------------ 笔记 / 任务 / 记忆 ------------------------- */

	notes = {
		list: async (userId: string): Promise<Note[]> =>
			this.db
				.selectFrom("notes")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("updated_at", "desc")
				.execute(),

		create: async (data: {
			user_id: string;
			title?: string;
			content?: string;
		}): Promise<Note> => {
			const ts = now();
			return this.db
				.insertInto("notes")
				.values({
					id: uid("note"),
					user_id: data.user_id,
					title: data.title ?? "",
					content: data.content ?? "",
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Note>): Promise<Note> =>
			this.db
				.updateTable("notes")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("notes").where("id", "=", id).execute();
		},
	};

	projects = {
		list: async (userId: string): Promise<Project[]> =>
			this.db
				.selectFrom("projects")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("updated_at", "desc")
				.execute(),

		findById: async (id: string): Promise<Project | null> =>
			(await this.db
				.selectFrom("projects")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			user_id: string;
			name: string;
			description?: string;
		}): Promise<Project> => {
			const ts = now();
			return this.db
				.insertInto("projects")
				.values({
					id: uid("proj"),
					user_id: data.user_id,
					name: data.name,
					description: data.description ?? "",
					status: "active",
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Project>): Promise<Project> =>
			this.db
				.updateTable("projects")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("projects").where("id", "=", id).execute();
		},
	};

	tasks = {
		list: async (userId: string): Promise<Task[]> =>
			this.db
				.selectFrom("tasks")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("status", "asc")
				.orderBy("priority", "desc")
				.orderBy("created_at", "desc")
				.execute(),

		create: async (data: {
			user_id: string;
			title: string;
			notes?: string;
			priority?: number;
			due_at?: string | null;
		}): Promise<Task> => {
			const ts = now();
			return this.db
				.insertInto("tasks")
				.values({
					id: uid("task"),
					user_id: data.user_id,
					title: data.title,
					notes: data.notes ?? "",
					status: "todo",
					priority: data.priority ?? 0,
					due_at: data.due_at ?? null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Task>): Promise<Task> =>
			this.db
				.updateTable("tasks")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("tasks").where("id", "=", id).execute();
		},
	};

	memoryVersions = {
		listByMemory: async (memoryId: string): Promise<MemoryVersion[]> =>
			this.db
				.selectFrom("memory_versions")
				.selectAll()
				.where("memory_id", "=", memoryId)
				.orderBy("created_at", "desc")
				.execute(),

		create: async (data: {
			memory_id: string;
			user_id: string;
			key: string;
			content: string;
		}): Promise<MemoryVersion> =>
			this.db
				.insertInto("memory_versions")
				.values({ id: uid("memv"), ...data, created_at: now() })
				.returningAll()
				.executeTakeFirstOrThrow(),

		deleteByMemory: async (memoryId: string): Promise<void> => {
			await this.db
				.deleteFrom("memory_versions")
				.where("memory_id", "=", memoryId)
				.execute();
		},
	};

	memories = {
		list: async (userId: string): Promise<Memory[]> =>
			this.db
				.selectFrom("memories")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("updated_at", "desc")
				.execute(),

		upsert: async (data: {
			user_id: string;
			key: string;
			content: string;
		}): Promise<Memory> => {
			const existing = await this.db
				.selectFrom("memories")
				.selectAll()
				.where("user_id", "=", data.user_id)
				.where("key", "=", data.key)
				.executeTakeFirst();
			const ts = now();
			if (existing) {
				return this.db
					.updateTable("memories")
					.set({ content: data.content, updated_at: ts })
					.where("id", "=", existing.id)
					.returningAll()
					.executeTakeFirstOrThrow();
			}
			return this.db
				.insertInto("memories")
				.values({
					id: uid("mem"),
					user_id: data.user_id,
					key: data.key,
					content: data.content,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findByKey: async (userId: string, key: string): Promise<Memory | null> =>
			(await this.db
				.selectFrom("memories")
				.selectAll()
				.where("user_id", "=", userId)
				.where("key", "=", key)
				.executeTakeFirst()) ?? null,

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("memories").where("id", "=", id).execute();
		},
	};

	automations = {
		list: async (userId: string): Promise<Automation[]> =>
			this.db
				.selectFrom("automations")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc")
				.execute(),

		listAll: async (): Promise<Automation[]> =>
			this.db
				.selectFrom("automations")
				.selectAll()
				.where("enabled", "=", 1)
				.orderBy("created_at", "asc")
				.execute(),

		create: async (data: {
			user_id: string;
			name: string;
			prompt: string;
			schedule_cron: string;
		}): Promise<Automation> => {
			const ts = now();
			return this.db
				.insertInto("automations")
				.values({
					id: uid("auto"),
					user_id: data.user_id,
					name: data.name,
					prompt: data.prompt,
					schedule_cron: data.schedule_cron,
					enabled: 1,
					last_run_at: null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<Automation>): Promise<Automation> =>
			this.db
				.updateTable("automations")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("automations").where("id", "=", id).execute();
		},
	};

	/* ------------------------- Agent 团队 / 运行 ------------------------- */

	agentTeams = {
		list: async (userId: string): Promise<AgentTeam[]> =>
			this.db
				.selectFrom("agent_teams")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc")
				.execute(),

		findById: async (id: string): Promise<AgentTeam | null> =>
			(await this.db
				.selectFrom("agent_teams")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		create: async (data: {
			user_id: string;
			name: string;
			description?: string;
			roles: string;
		}): Promise<AgentTeam> => {
			const ts = now();
			return this.db
				.insertInto("agent_teams")
				.values({
					id: uid("team"),
					user_id: data.user_id,
					name: data.name,
					description: data.description ?? "",
					roles: data.roles,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<AgentTeam>): Promise<AgentTeam> =>
			this.db
				.updateTable("agent_teams")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		delete: async (id: string): Promise<void> => {
			await this.db.deleteFrom("agent_teams").where("id", "=", id).execute();
		},
	};

	agentRuns = {
		create: async (data: {
			team_id: string;
			user_id: string;
			goal: string;
			model: string;
		}): Promise<AgentRun> => {
			const ts = now();
			return this.db
				.insertInto("agent_runs")
				.values({
					id: uid("run"),
					team_id: data.team_id,
					user_id: data.user_id,
					goal: data.goal,
					model: data.model,
					status: "running",
					plan: null,
					result: null,
					error_message: null,
					cost_micros: 0,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		update: async (id: string, data: Partial<AgentRun>): Promise<AgentRun> =>
			this.db
				.updateTable("agent_runs")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),

		updateIfRunning: async (id: string, data: Partial<AgentRun>): Promise<AgentRun | null> =>
			(await this.db
				.updateTable("agent_runs")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.where("status", "=", "running")
				.returningAll()
				.executeTakeFirst()) ?? null,

		cancel: async (id: string, userId: string): Promise<AgentRun | null> =>
			(await this.db
				.updateTable("agent_runs")
				.set({ status: "canceled", error_message: "运行已取消", updated_at: now() })
				.where("id", "=", id)
				.where("user_id", "=", userId)
				.where("status", "=", "running")
				.returningAll()
				.executeTakeFirst()) ?? null,

		findById: async (id: string): Promise<AgentRun | null> =>
			(await this.db
				.selectFrom("agent_runs")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		listByUser: async (userId: string, limit = 30): Promise<AgentRun[]> =>
			this.db
				.selectFrom("agent_runs")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc")
				.limit(limit)
				.execute(),
	};

	/* ------------------------------ 支付订单 ----------------------------- */

	paymentOrders = {
		create: async (data: {
			user_id: string;
			provider: string;
			amount_micros: number;
			currency?: string;
			plan_id?: string | null;
			external_id?: string | null;
			pay_url?: string | null;
			payload?: string | null;
		}): Promise<PaymentOrder> => {
			const ts = now();
			return this.db
				.insertInto("payment_orders")
				.values({
					id: uid("order"),
					user_id: data.user_id,
					provider: data.provider,
					amount_micros: data.amount_micros,
					currency: data.currency ?? "CNY",
					status: "pending",
					external_id: data.external_id ?? null,
					pay_url: data.pay_url ?? null,
					plan_id: data.plan_id ?? null,
					payload: data.payload ?? null,
					paid_at: null,
					created_at: ts,
					updated_at: ts,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
		},

		findById: async (id: string): Promise<PaymentOrder | null> =>
			(await this.db
				.selectFrom("payment_orders")
				.selectAll()
				.where("id", "=", id)
				.executeTakeFirst()) ?? null,

		findByExternalId: async (externalId: string): Promise<PaymentOrder | null> =>
			(await this.db
				.selectFrom("payment_orders")
				.selectAll()
				.where("external_id", "=", externalId)
				.executeTakeFirst()) ?? null,

		listByUser: async (userId: string, limit = 50): Promise<PaymentOrder[]> =>
			this.db
				.selectFrom("payment_orders")
				.selectAll()
				.where("user_id", "=", userId)
				.orderBy("created_at", "desc")
				.limit(limit)
				.execute(),

		listAll: async (limit = 100): Promise<PaymentOrder[]> =>
			this.db
				.selectFrom("payment_orders")
				.selectAll()
				.orderBy("created_at", "desc")
				.limit(limit)
				.execute(),

		update: async (id: string, data: Partial<PaymentOrder>): Promise<PaymentOrder> =>
			this.db
				.updateTable("payment_orders")
				.set({ ...data, updated_at: now() })
				.where("id", "=", id)
				.returningAll()
				.executeTakeFirstOrThrow(),
	};

	/* ------------------------------ 系统设置 ----------------------------- */

	settings = {
		get: async (key: string): Promise<string | null> => {
			const row = await this.db
				.selectFrom("settings")
				.selectAll()
				.where("key", "=", key)
				.executeTakeFirst();
			return row?.value ?? null;
		},

		set: async (key: string, value: string): Promise<void> => {
			const existing = await this.db
				.selectFrom("settings")
				.selectAll()
				.where("key", "=", key)
				.executeTakeFirst();
			if (existing) {
				await this.db.updateTable("settings").set({ value }).where("key", "=", key).execute();
			} else {
				await this.db.insertInto("settings").values({ key, value: value as Setting["value"] }).execute();
			}
		},

		all: async (): Promise<Setting[]> =>
			this.db.selectFrom("settings").selectAll().execute(),
	};
}
