/**
 * 应用环境变量与绑定定义
 */

export interface AppEnv {
	// 绑定
	DB: D1Database;
	HYPERDRIVE?: Hyperdrive;
	BUCKET: R2Bucket;
	AI: Ai;
	ASSETS?: Fetcher;
	BROWSER?: Fetcher;
	REMOTE_RELAY?: DurableObjectNamespace<import("./services/remote-relay").RemoteRelay>;
	REMOTE_RELAY_SECRET?: string;
	REMOTE_RELAY_URL?: string;

	// 存储驱动：d1 | postgres（默认 d1）
	STORAGE_DRIVER?: string;
	// PostgreSQL 直连串（无 Hyperdrive 时使用）
	DATABASE_URL?: string;

	// 安全
	JWT_SECRET: string;
	ENCRYPTION_KEY?: string;

	// 单实例组织的 OIDC。管理员在服务端配置，含密钥的 JSON 必须使用 Worker Secret。
	OIDC_REDIRECT_URI?: string; // 固定 https://<实例域名>/api/auth/oidc/callback
	OIDC_PROVIDERS?: string; // JSON 数组：{id,name,issuer,client_id,client_secret?}
	OIDC_USER_BINDINGS?: string; // JSON 数组：{issuer,subject,user_id}，仅关联既有本地用户

	// 组织集成凭证仅通过服务端 Secret 注入，不接受来自客户端的 API 基址或凭证。
	GITHUB_TOKEN?: string;
	CLOUDFLARE_API_TOKEN?: string;

	// 业务
	APP_NAME?: string;
	ADMIN_EMAIL?: string;
	// 首次初始化令牌（可选）：设置后 /api/setup 需携带 x-setup-token
	SETUP_TOKEN?: string;
	CORS_ORIGINS?: string;
	BUCKET_CDN?: string;

	// 对象存储后端：r2 | s3（默认 r2）
	STORAGE_BACKEND?: string;
	S3_ENDPOINT?: string;
	S3_REGION?: string;
	S3_BUCKET?: string;
	S3_ACCESS_KEY_ID?: string;
	S3_SECRET_ACCESS_KEY?: string;
	S3_PUBLIC_URL?: string;

	// SkillHub 索引地址（JSON 数组）
	SKILLHUB_INDEX?: string;

	// 支付
	PAYMENT_PUBLIC_URL?: string;
	NOWPAYMENTS_API_KEY?: string;
	NOWPAYMENTS_IPN_SECRET?: string;
	ZPAY_PID?: string;
	ZPAY_KEY?: string;
	ZPAY_GATEWAY?: string;

	// 邮件
	PLUNK_API_KEY?: string;
	MAIL_FROM?: string;
	// Cloudflare Email Service（send_email 绑定），无需第三方 API Key
	EMAIL?: {
		send(message: {
			to: string | string[];
			from: string | { email: string; name?: string };
			subject: string;
			html?: string;
			text?: string;
		}): Promise<unknown>;
	};

	// 内置工具
	BRAVE_API_KEY?: string;
	OPENROUTER_BASE_URL?: string;
	OPENROUTER_API_KEY?: string;
	BROWSER_URL?: string;
}

/** Hono 上下文变量：登录用户 */
export interface AppVariables {
	user: import("./db/types").User | null;
	apiKeyId: string | null;
	requestId: string;
}
