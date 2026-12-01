/**
 * 支付路由：套餐购买、订单、回调
 * 已内置：manual（管理员确认）、nowpayments（加密支付）
 * zpay / dodo / waffo 通过适配器接口扩展（缺商户凭据时返回未配置）
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import type { AppEnv } from "../env";
import type { PaymentOrder, User } from "../db/types";
import { repo, requireAdmin, requireAuth } from "../middleware/auth";
import { badRequest, notFound, unauthorized } from "../lib/api-error";
import { randomHex, timingSafeEqual, toHex } from "../lib/crypto";
import {
	createZpayPayUrl,
	moneyToMicros,
	verifyZpaySign,
} from "../services/zpay";

export const paymentRoutes = new Hono<HonoApp>();

paymentRoutes.get("/plans", requireAuth, async (c) => {
	return c.json({ plans: await repo(c.env).plans.listAll() });
});

interface CreateOrderBody {
	plan_id?: string;
	amount_micros?: number;
	provider?: string;
}

paymentRoutes.post("/orders", requireAuth, async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as CreateOrderBody;
	const r = repo(c.env);
	const provider = body.provider ?? "manual";

	let amount = Math.round(body.amount_micros ?? 0);
	let planName: string | null = null;
	if (body.plan_id) {
		const plan = await r.plans.findById(body.plan_id);
		if (!plan) throw notFound("套餐不存在");
		amount = plan.price_micros;
		planName = plan.name;
	}
	if (amount <= 0) throw badRequest("金额必须大于 0");

	if (provider === "nowpayments") {
		if (!c.env.NOWPAYMENTS_API_KEY) {
			throw badRequest("未配置 NOWPAYMENTS_API_KEY");
		}
		const order = await r.paymentOrders.create({
			user_id: user.id,
			provider,
			amount_micros: amount,
			plan_id: body.plan_id ?? null,
			payload: planName ? JSON.stringify({ planName }) : null,
		});
		const res = await fetch("https://api.nowpayments.io/v1/invoice", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-api-key": c.env.NOWPAYMENTS_API_KEY,
			},
			body: JSON.stringify({
				price_amount: amount / 1_000_000,
				price_currency: "cny",
				order_id: order.id,
				order_description: planName ?? "余额充值",
				ipn_callback_url: `${c.env.PAYMENT_PUBLIC_URL ?? new URL(c.req.url).origin}/api/payments/webhook/nowpayments`,
			}),
		});
		if (!res.ok) {
			throw badRequest(`创建支付单失败：${await res.text()}`);
		}
		const data = (await res.json()) as { id?: string | number; invoice_url?: string };
		const updated = await r.paymentOrders.update(order.id, {
			external_id: data.id ? String(data.id) : null,
			pay_url: data.invoice_url ?? null,
		});
		return c.json({ order: updated });
	}

	if (provider === "zpay") {
		if (!c.env.ZPAY_PID || !c.env.ZPAY_KEY) {
			throw badRequest("未配置 ZPAY_PID / ZPAY_KEY，无法使用该支付方式");
		}
		const order = await r.paymentOrders.create({
			user_id: user.id,
			provider,
			amount_micros: amount,
			plan_id: body.plan_id ?? null,
			payload: planName ? JSON.stringify({ planName }) : null,
		});
		const publicUrl = c.env.PAYMENT_PUBLIC_URL ?? new URL(c.req.url).origin;
		const payUrl = createZpayPayUrl(
			{
				pid: c.env.ZPAY_PID,
				key: c.env.ZPAY_KEY,
				gateway: c.env.ZPAY_GATEWAY,
			},
			{
				orderId: order.id,
				amountMicros: amount,
				name: planName ?? "余额充值",
				payType: "alipay",
				notifyUrl: `${publicUrl}/api/payments/webhook/zpay`,
				returnUrl: `${publicUrl}/recharge`,
			},
		);
		const updated = await r.paymentOrders.update(order.id, { pay_url: payUrl });
		return c.json({ order: updated });
	}

	const order = await r.paymentOrders.create({
		user_id: user.id,
		provider: "manual",
		amount_micros: amount,
		plan_id: body.plan_id ?? null,
		payload: planName ? JSON.stringify({ planName }) : null,
	});
	return c.json({ order });
});

paymentRoutes.get("/orders", requireAuth, async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const orders = await repo(c.env).paymentOrders.listByUser(user.id);
	return c.json({ orders });
});

/** 管理员查看全部订单 / 手动确认到账 */
paymentRoutes.get("/admin/orders", requireAuth, requireAdmin, async (c) => {
	return c.json({ orders: await repo(c.env).paymentOrders.listAll(200) });
});

paymentRoutes.post("/admin/orders/:id/paid", requireAuth, requireAdmin, async (c) => {
	const order = await repo(c.env).paymentOrders.findById(c.req.param("id"));
	if (!order) throw notFound("订单不存在");
	const result = await fulfillOrder(c.env, order);
	return c.json({ order: result });
});

/** 易支付异步回调（GET，返回纯文本 success） */
paymentRoutes.get("/webhook/zpay", async (c) => {
	if (!c.env.ZPAY_KEY) return c.text("fail", 400);
	const params: Record<string, string> = {};
	for (const [k, v] of new URL(c.req.url).searchParams) params[k] = v;
	if (!verifyZpaySign(params, c.env.ZPAY_KEY)) {
		return c.text("fail", 400);
	}
	const orderId = params.out_trade_no;
	if (!orderId) return c.text("fail", 400);
	const order = await repo(c.env).paymentOrders.findById(orderId);
	if (!order) return c.text("fail", 404);
	const paidMicros = moneyToMicros(params.money ?? "0");
	if (paidMicros !== order.amount_micros) return c.text("fail", 400);
	if (params.trade_status === "TRADE_SUCCESS" || params.trade_status === "TRADE_FINISHED") {
		await fulfillOrder(c.env, order);
	}
	return c.text("success");
});

/** NowPayments IPN 回调 */
paymentRoutes.post("/webhook/nowpayments", async (c) => {
	const raw = await c.req.text();
	if (c.env.NOWPAYMENTS_IPN_SECRET) {
		const signature = c.req.header("x-nowpayments-sig") ?? "";
		const ok = await verifyNowPayments(raw, signature, c.env.NOWPAYMENTS_IPN_SECRET);
		if (!ok) return c.json({ ok: false, error: "invalid signature" }, 401);
	}
	const payload = JSON.parse(raw) as {
		order_id?: string;
		payment_status?: string;
	};
	if (!payload.order_id) return c.json({ ok: true });
	const order = await repo(c.env).paymentOrders.findById(payload.order_id);
	if (!order) return c.json({ ok: false }, 404);
	if (payload.payment_status === "finished" || payload.payment_status === "confirmed") {
		await fulfillOrder(c.env, order);
	}
	return c.json({ ok: true });
});

async function verifyNowPayments(
	raw: string,
	signature: string,
	secret: string,
): Promise<boolean> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-512" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
	return timingSafeEqual(toHex(mac), signature.toLowerCase());
}

/** 把订单标记为已支付并发放额度/订阅（幂等） */
export async function fulfillOrder(
	env: AppEnv,
	order: PaymentOrder,
): Promise<PaymentOrder> {
	const r = repo(env);
	if (order.status === "paid") return order;
	const user: User | null = await r.users.findById(order.user_id);
	if (!user) throw notFound("用户不存在");

	if (order.plan_id) {
		const plan = await r.plans.findById(order.plan_id);
		if (plan) {
			const startedAt = new Date();
			const expiresAt =
				plan.period_days > 0
					? new Date(startedAt.getTime() + plan.period_days * 86400_000).toISOString()
					: "9999-12-31T00:00:00.000Z";
			await r.subscriptions.create({
				user_id: user.id,
				plan_id: plan.id,
				started_at: startedAt.toISOString(),
				expires_at: expiresAt,
				remaining_quota_micros: plan.included_quota_micros,
			});
			await r.ledger.create({
				user_id: user.id,
				entry_type: "purchase",
				amount_micros: 0,
				balance_before_micros: user.balance_micros,
				balance_after_micros: user.balance_micros,
				reference_id: order.id,
				notes: `购买套餐 ${plan.name}`,
			});
		}
	} else {
		const before = user.balance_micros;
		await r.users.adjustBalance(user.id, order.amount_micros);
		await r.ledger.create({
			user_id: user.id,
			entry_type: "purchase",
			amount_micros: order.amount_micros,
			balance_before_micros: before,
			balance_after_micros: before + order.amount_micros,
			reference_id: order.id,
			notes: `充值（${order.provider}）`,
		});
	}

	return r.paymentOrders.update(order.id, {
		status: "paid",
		paid_at: new Date().toISOString(),
	});
}

paymentRoutes.get("/config", requireAuth, (c) => {
	return c.json({
		providers: {
			manual: true,
			nowpayments: Boolean(c.env.NOWPAYMENTS_API_KEY),
			zpay: Boolean(c.env.ZPAY_PID && c.env.ZPAY_KEY),
		},
		order_prefix: randomHex(4),
	});
});
