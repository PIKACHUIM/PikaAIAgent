/**
 * 文件路由：上传、下载、元数据
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { publicFileUrl } from "../services/media";
import { getStorage } from "../lib/storage";

export const fileRoutes = new Hono<HonoApp>();

const MAX_SIZE = 50 * 1024 * 1024; // 50MB

fileRoutes.post("/upload", requireAuth, async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();

	const form = await c.req.formData();
	const file = form.get("file");
	if (!(file instanceof File)) throw badRequest("缺少 file 字段");
	if (file.size > MAX_SIZE) throw badRequest("文件超过 50MB 限制");

	const ext = file.name.includes(".") ? file.name.split(".").pop() : "bin";
	const key = `uploads/${user.id}/${Date.now()}-${Math.random()
		.toString(36)
		.slice(2, 8)}.${ext}`;
	const buf = await file.arrayBuffer();
	await c.env.BUCKET.put(key, buf, {
		httpMetadata: { contentType: file.type || "application/octet-stream" },
	});

	const url = publicFileUrl(c.env, key);
	const row = await repo(c.env).files.create({
		url,
		mime_type: file.type || "application/octet-stream",
		file_name: file.name,
		size: file.size,
		user_id: user.id,
	});
	return c.json({
		id: row.id,
		url: row.url,
		file_name: row.file_name,
		mime_type: row.mime_type,
		size: row.size,
	});
});

fileRoutes.get("/meta/:id", requireAuth, async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const row = await repo(c.env).files.findById(c.req.param("id"));
	if (!row) throw notFound("文件不存在");
	if (row.user_id !== user.id && user.role !== "admin") throw forbidden();
	return c.json(row);
});

/**
 * 原始文件访问：/api/files/raw/<key...>
 * 仅允许 media/ 与 uploads/ 前缀，key 本身不可猜测。
 */
fileRoutes.get("/raw/*", async (c) => {
	const key = decodeURIComponent(c.req.path.replace(/^.*\/raw\//, ""));
	if (!key.startsWith("media/") && !key.startsWith("uploads/")) {
		throw forbidden("非法的文件路径");
	}
	const object = await getStorage(c.env).get(key);
	if (!object) throw notFound("文件不存在");
	const headers = new Headers();
	headers.set("content-type", object.contentType);
	if (object.etag) headers.set("etag", object.etag);
	headers.set("cache-control", "public, max-age=31536000, immutable");
	return new Response(object.body, { headers });
});
