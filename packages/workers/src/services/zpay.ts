/**
 * 易支付（Z-Pay / zpayz.cn）签名与下单
 * 文档约定：参数按 key 升序拼接 k=v&...，末尾追加商户密钥后 MD5。
 */

import { md5Hex } from "../lib/md5";
import { timingSafeEqual } from "../lib/crypto";

export interface ZpayOptions {
	pid: string;
	key: string;
	gateway?: string;
}

const DEFAULT_GATEWAY = "https://zpayz.cn/submit.php";

/** 过滤空值与签名占位字段 */
function signEntries(params: Record<string, string | number | undefined>): Array<[string, string]> {
	return Object.entries(params)
		.filter(([k, v]) => k !== "sign" && k !== "sign_type" && v !== undefined && v !== "")
		.map(([k, v]) => [k, String(v)] as [string, string])
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function zpaySign(
	params: Record<string, string | number | undefined>,
	key: string,
): string {
	const query = signEntries(params)
		.map(([k, v]) => `${k}=${v}`)
		.join("&");
	return md5Hex(`${query}${key}`);
}

export function verifyZpaySign(
	params: Record<string, string | number | undefined>,
	key: string,
): boolean {
	const provided = String(params.sign ?? "").toLowerCase();
	if (!provided) return false;
	return timingSafeEqual(zpaySign(params, key), provided);
}

export interface CreateZpayPayUrlArgs {
	orderId: string;
	amountMicros: number;
	name: string;
	payType?: string;
	notifyUrl: string;
	returnUrl?: string;
}

/** 生成跳转收银台的完整 URL */
export function createZpayPayUrl(opts: ZpayOptions, args: CreateZpayPayUrlArgs): string {
	const params: Record<string, string | number> = {
		pid: opts.pid,
		type: args.payType ?? "alipay",
		out_trade_no: args.orderId,
		notify_url: args.notifyUrl,
		name: args.name,
		money: (args.amountMicros / 1_000_000).toFixed(2),
	};
	if (args.returnUrl) params.return_url = args.returnUrl;
	params.sign = zpaySign(params, opts.key);
	params.sign_type = "MD5";
	const gateway = opts.gateway || DEFAULT_GATEWAY;
	const qs = new URLSearchParams(
		Object.entries(params).map(([k, v]) => [k, String(v)]),
	);
	return `${gateway}${gateway.includes("?") ? "&" : "?"}${qs.toString()}`;
}

/** 金额字符串转微元，容忍两位小数 */
export function moneyToMicros(money: string): number {
	const value = Number.parseFloat(money);
	if (!Number.isFinite(value) || value < 0) return -1;
	return Math.round(value * 1_000_000);
}
