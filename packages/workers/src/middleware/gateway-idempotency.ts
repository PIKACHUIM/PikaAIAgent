import { createMiddleware } from "hono/factory";
import { getDb } from "../db";
import { badRequest, conflict } from "../lib/api-error";
import { sha256Hex } from "../lib/crypto";
import type { HonoApp } from "../types/hono";

// A completed key returns 409 without repeating the upstream call. A failed
// attempt releases its lease. An abandoned process can be retried after expiry.
export const gatewayIdempotency = createMiddleware<HonoApp>(async (c, next) => {
	const key = c.req.header("Idempotency-Key");
	if (key === undefined || c.req.method !== "POST") return next();
	if (!/^[\x21-\x7e]{1,128}$/.test(key))
		throw badRequest("Idempotency-Key 格式无效");
	const user = c.get("user")!;
	const id = await sha256Hex(JSON.stringify([user.id, c.req.path, key]));
	const owner = crypto.randomUUID();
	const now = new Date();
	const db = getDb(c.env);
	const lease = {
		id,
		owner,
		expires_at: new Date(now.getTime() + 15 * 60_000).toISOString(),
	};
	const claimed = await db
		.insertInto("gateway_claims")
		.values(lease)
		.onConflict((oc) =>
			oc
				.column("id")
				.doUpdateSet(lease)
				.where("gateway_claims.expires_at", "<", now.toISOString()),
		)
		.returning("id")
		.executeTakeFirst();
	if (!claimed) throw conflict("请求处理中，请稍后重试");
	const release = () =>
		db
			.deleteFrom("gateway_claims")
			.where("id", "=", id)
			.where("owner", "=", owner)
			.execute();
	let streaming = false;
	try {
		if (
			await db
				.selectFrom("usage_logs")
				.select("id")
				.where("id", "=", id)
				.executeTakeFirst()
		)
			throw conflict("请求已结算");
		c.set("requestId", id);
		await next();
		if (
			!c.res.body ||
			!c.res.headers.get("content-type")?.startsWith("text/event-stream")
		)
			return;
		const reader = c.res.body.getReader();
		c.res = new Response(
			new ReadableStream({
				async pull(controller) {
					try {
						const chunk = await reader.read();
						if (chunk.done) {
							await release();
							controller.close();
						} else controller.enqueue(chunk.value);
					} catch (error) {
						await release();
						controller.error(error);
					}
				},
				async cancel(reason) {
					try {
						await reader.cancel(reason);
					} finally {
						await release();
					}
				},
			}),
			c.res,
		);
		streaming = true;
	} finally {
		if (!streaming) await release();
	}
});
