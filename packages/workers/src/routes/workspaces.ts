/**
 * 工作空间路由：/api/workspaces
 * 文件存放于 R2/S3，支持上传、zip 解压、GitHub 仓库导入
 */

import { Hono } from "hono";
import { unzipSync } from "fflate";
import type { HonoApp } from "../types/hono";
import type { AppEnv } from "../env";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";
import { getStorage } from "../lib/storage";

export const workspaceRoutes = new Hono<HonoApp>();

workspaceRoutes.use("*", requireAuth);

const MAX_TOTAL = 30 * 1024 * 1024;

function mimeOf(path: string): string {
	const ext = path.split(".").pop()?.toLowerCase() ?? "";
	const map: Record<string, string> = {
		png: "image/png",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		webp: "image/webp",
		gif: "image/gif",
		svg: "image/svg+xml",
		mp4: "video/mp4",
		webm: "video/webm",
		pdf: "application/pdf",
		json: "application/json",
		md: "text/markdown",
		txt: "text/plain",
		html: "text/html",
		css: "text/css",
		js: "text/javascript",
		ts: "text/plain",
		tsx: "text/plain",
		py: "text/plain",
		go: "text/plain",
		rs: "text/plain",
		java: "text/plain",
		yml: "text/plain",
		yaml: "text/plain",
	};
	return map[ext] ?? "application/octet-stream";
}

async function assertWorkspace(
	env: AppEnv,
	user: { id: string; role: string },
	id: string,
) {
	const ws = await repo(env).workspaces.findById(id);
	if (!ws) throw notFound("工作空间不存在");
	if (ws.user_id !== user.id && user.role !== "admin") throw forbidden();
	return ws;
}

async function storeEntries(
	env: AppEnv,
	workspaceId: string,
	entries: Array<{ path: string; bytes: Uint8Array }>,
): Promise<number> {
	const storage = getStorage(env);
	const r = repo(env);
	let total = 0;
	for (const entry of entries) {
		if (entry.bytes.byteLength === 0) continue;
		total += entry.bytes.byteLength;
		if (total > MAX_TOTAL) throw badRequest("导入内容超过 30MB 限制");
		const key = `workspaces/${workspaceId}/${entry.path}`;
		await storage.put(key, entry.bytes, mimeOf(entry.path));
		await r.workspaceFiles.upsert({
			workspace_id: workspaceId,
			path: entry.path,
			size: entry.bytes.byteLength,
			mime_type: mimeOf(entry.path),
			storage_key: key,
		});
	}
	await r.workspaces.touch(workspaceId);
	return entries.filter((e) => e.bytes.byteLength > 0).length;
}

workspaceRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ workspaces: await repo(c.env).workspaces.listByUser(user.id) });
});

workspaceRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { name?: string; description?: string };
	if (!body.name) throw badRequest("name 必填");
	const ws = await repo(c.env).workspaces.create({
		user_id: user.id,
		name: body.name,
		description: body.description,
	});
	return c.json({ workspace: ws });
});

workspaceRoutes.get("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const files = await repo(c.env).workspaceFiles.list(ws.id);
	return c.json({ workspace: ws, files });
});

workspaceRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	await repo(c.env).workspaces.delete(ws.id);
	return c.json({ ok: true });
});

/** 上传一个或多个文件，可传 path 保持目录结构 */
workspaceRoutes.post("/:id/files", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const form = await c.req.formData();
	const basePath = (form.get("path") as string | null)?.replace(/^\/+|\/+$/g, "") ?? "";
	const files = form.getAll("file").filter((f): f is File => f instanceof File);
	if (files.length === 0) throw badRequest("缺少 file 字段");

	const entries: Array<{ path: string; bytes: Uint8Array }> = [];
	for (const file of files) {
		// webkitRelativePath 在浏览器目录上传时可用
		const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
		const name = rel && rel.length > 0 ? rel : file.name;
		const path = basePath ? `${basePath}/${name}` : name;
		entries.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
	}
	const count = await storeEntries(c.env, ws.id, entries);
	return c.json({ ok: true, count });
});

/** 上传 zip 并解压 */
workspaceRoutes.post("/:id/import/zip", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const form = await c.req.formData();
	const file = form.get("file");
	if (!(file instanceof File)) throw badRequest("缺少 zip 文件");
	if (file.size > MAX_TOTAL) throw badRequest("压缩包超过 30MB");

	let unzipped: Record<string, Uint8Array>;
	try {
		unzipped = unzipSync(new Uint8Array(await file.arrayBuffer()));
	} catch {
		throw badRequest("无法解析压缩包，请确认是 zip 格式");
	}
	const prefix = (form.get("prefix") as string | null)?.replace(/^\/+|\/+$/g, "") ?? "";
	const entries = Object.entries(unzipped)
		.filter(([path]) => !path.endsWith("/"))
		.map(([path, bytes]) => ({
			path: prefix ? `${prefix}/${path}` : path,
			bytes,
		}));
	const count = await storeEntries(c.env, ws.id, entries);
	return c.json({ ok: true, count });
});

/** 从 GitHub 仓库导入（默认分支 main） */
workspaceRoutes.post("/:id/import/git", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const body = (await c.req.json()) as { url?: string; branch?: string };
	if (!body.url) throw badRequest("缺少仓库地址");

	const match = body.url
		.replace(/\.git$/, "")
		.match(/github\.com[/:]([^/]+)\/([^/]+)/i);
	if (!match) throw badRequest("目前仅支持 GitHub 仓库地址");
	const [, owner, repoName] = match;
	const branch = body.branch || "main";
	const archive = `https://codeload.github.com/${owner}/${repoName}/zip/refs/heads/${branch}`;
	const res = await fetch(archive);
	if (!res.ok) throw badRequest(`下载仓库失败（${res.status}），请检查分支名`);
	const buf = new Uint8Array(await res.arrayBuffer());
	if (buf.byteLength > MAX_TOTAL) throw badRequest("仓库压缩包超过 30MB");

	const unzipped = unzipSync(buf);
	const entries = Object.entries(unzipped)
		.filter(([path]) => !path.endsWith("/"))
		.map(([path, bytes]) => {
			const slash = path.indexOf("/");
			return {
				path: slash >= 0 ? path.slice(slash + 1) : path,
				bytes,
			};
		});
	const count = await storeEntries(c.env, ws.id, entries);
	return c.json({ ok: true, count, branch });
});

workspaceRoutes.get("/:id/file", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const path = c.req.query("path");
	if (!path) throw badRequest("缺少 path");
	const row = await repo(c.env).workspaceFiles.findByPath(ws.id, path);
	if (!row) throw notFound("文件不存在");
	const object = await getStorage(c.env).get(row.storage_key);
	if (!object) throw notFound("文件内容不存在");
	const headers = new Headers();
	headers.set("content-type", row.mime_type);
	headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(path.split("/").pop() ?? path)}`);
	return new Response(object.body, { headers });
});

workspaceRoutes.delete("/:id/file", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const ws = await assertWorkspace(c.env, user, c.req.param("id"));
	const path = c.req.query("path");
	if (!path) throw badRequest("缺少 path");
	const row = await repo(c.env).workspaceFiles.findByPath(ws.id, path);
	await repo(c.env).workspaceFiles.delete(ws.id, path);
	if (row) await getStorage(c.env).delete(row.storage_key);
	return c.json({ ok: true });
});
