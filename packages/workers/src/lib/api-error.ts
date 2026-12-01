/**
 * 统一错误类型
 */

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		public details?: unknown,
	) {
		super(message);
		this.name = "ApiError";
	}
}

export const badRequest = (message: string, details?: unknown) =>
	new ApiError(400, "bad_request", message, details);

export const unauthorized = (message = "未登录或凭证已失效") =>
	new ApiError(401, "unauthorized", message);

export const forbidden = (message = "没有权限执行该操作") =>
	new ApiError(403, "forbidden", message);

export const notFound = (message = "资源不存在") =>
	new ApiError(404, "not_found", message);

export const conflict = (message: string) => new ApiError(409, "conflict", message);

export const tooManyRequests = (message: string) =>
	new ApiError(429, "too_many_requests", message);

export const insufficientBalance = (message = "余额不足，请充值后再试") =>
	new ApiError(402, "insufficient_balance", message);
