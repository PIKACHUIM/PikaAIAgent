/**
 * 工作台路由：笔记 / 任务 / 记忆 / 自动化
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/api-error";

export const notesRoutes = new Hono<HonoApp>();
notesRoutes.use("*", requireAuth);

notesRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ notes: await repo(c.env).notes.list(user.id) });
});

notesRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { title?: string; content?: string };
	const note = await repo(c.env).notes.create({
		user_id: user.id,
		title: body.title,
		content: body.content,
	});
	return c.json({ note });
});

notesRoutes.patch("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const notes = await r.notes.list(user.id);
	const note = notes.find((n) => n.id === c.req.param("id"));
	if (!note) throw notFound("笔记不存在");
	if (note.user_id !== user.id) throw forbidden();
	const body = (await c.req.json()) as { title?: string; content?: string };
	const updated = await r.notes.update(note.id, {
		...(body.title !== undefined ? { title: body.title } : {}),
		...(body.content !== undefined ? { content: body.content } : {}),
	});
	return c.json({ note: updated });
});

notesRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const notes = await r.notes.list(user.id);
	const note = notes.find((n) => n.id === c.req.param("id"));
	if (!note) throw notFound("笔记不存在");
	await r.notes.delete(note.id);
	return c.json({ ok: true });
});

/* -------------------------------- 任务 -------------------------------- */

export const tasksRoutes = new Hono<HonoApp>();
tasksRoutes.use("*", requireAuth);

tasksRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ tasks: await repo(c.env).tasks.list(user.id) });
});

tasksRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		title?: string;
		notes?: string;
		priority?: number;
		due_at?: string;
	};
	if (!body.title) throw badRequest("title 必填");
	const task = await repo(c.env).tasks.create({
		user_id: user.id,
		title: body.title,
		notes: body.notes,
		priority: body.priority,
		due_at: body.due_at,
	});
	return c.json({ task });
});

tasksRoutes.patch("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const tasks = await r.tasks.list(user.id);
	const task = tasks.find((t) => t.id === c.req.param("id"));
	if (!task) throw notFound("任务不存在");
	const body = (await c.req.json()) as {
		title?: string;
		notes?: string;
		status?: "todo" | "doing" | "done";
		priority?: number;
		due_at?: string | null;
	};
	const updated = await r.tasks.update(task.id, {
		...(body.title !== undefined ? { title: body.title } : {}),
		...(body.notes !== undefined ? { notes: body.notes } : {}),
		...(body.status !== undefined ? { status: body.status } : {}),
		...(body.priority !== undefined ? { priority: body.priority } : {}),
		...(body.due_at !== undefined ? { due_at: body.due_at } : {}),
	});
	return c.json({ task: updated });
});

tasksRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const tasks = await r.tasks.list(user.id);
	const task = tasks.find((t) => t.id === c.req.param("id"));
	if (!task) throw notFound("任务不存在");
	await r.tasks.delete(task.id);
	return c.json({ ok: true });
});

/* -------------------------------- 记忆 -------------------------------- */

export const memoriesRoutes = new Hono<HonoApp>();
memoriesRoutes.use("*", requireAuth);

memoriesRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ memories: await repo(c.env).memories.list(user.id) });
});

memoriesRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { key?: string; content?: string };
	if (!body.key || !body.content) throw badRequest("key 与 content 必填");
	const key = body.key.trim();
	const content = body.content.trim();
	const r = repo(c.env);
	const existing = await r.memories.findByKey(user.id, key);
	let conflict: { previous: string; previous_updated_at: string } | null = null;
	if (existing && existing.content !== content) {
		await r.memoryVersions.create({
			memory_id: existing.id,
			user_id: user.id,
			key,
			content: existing.content,
		});
		conflict = {
			previous: existing.content,
			previous_updated_at: existing.updated_at,
		};
	}
	const memory = await r.memories.upsert({ user_id: user.id, key, content });
	return c.json({ memory, conflict });
});

memoriesRoutes.get("/:id/versions", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const list = await r.memories.list(user.id);
	const memory = list.find((m) => m.id === c.req.param("id"));
	if (!memory) throw notFound("记忆不存在");
	return c.json({ versions: await r.memoryVersions.listByMemory(memory.id) });
});

memoriesRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const list = await r.memories.list(user.id);
	const memory = list.find((m) => m.id === c.req.param("id"));
	if (!memory) throw notFound("记忆不存在");
	await r.memoryVersions.deleteByMemory(memory.id);
	await r.memories.delete(memory.id);
	return c.json({ ok: true });
});

/* ------------------------------- 自动化 ------------------------------- */

export const automationsRoutes = new Hono<HonoApp>();
automationsRoutes.use("*", requireAuth);

automationsRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ automations: await repo(c.env).automations.list(user.id) });
});

automationsRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		name?: string;
		prompt?: string;
		schedule_cron?: string;
	};
	if (!body.name || !body.prompt) throw badRequest("name 与 prompt 必填");
	const automation = await repo(c.env).automations.create({
		user_id: user.id,
		name: body.name,
		prompt: body.prompt,
		schedule_cron: body.schedule_cron ?? "0 9 * * *",
	});
	return c.json({ automation });
});

automationsRoutes.patch("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const list = await r.automations.list(user.id);
	const automation = list.find((a) => a.id === c.req.param("id"));
	if (!automation) throw notFound("自动化不存在");
	const body = (await c.req.json()) as {
		name?: string;
		prompt?: string;
		schedule_cron?: string;
		enabled?: boolean;
	};
	const updated = await r.automations.update(automation.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
		...(body.schedule_cron !== undefined ? { schedule_cron: body.schedule_cron } : {}),
		...(body.enabled !== undefined ? { enabled: body.enabled ? 1 : 0 } : {}),
	});
	return c.json({ automation: updated });
});

automationsRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const list = await r.automations.list(user.id);
	const automation = list.find((a) => a.id === c.req.param("id"));
	if (!automation) throw notFound("自动化不存在");
	await r.automations.delete(automation.id);
	return c.json({ ok: true });
});

/* -------------------------------- 项目 -------------------------------- */

export const projectsRoutes = new Hono<HonoApp>();
projectsRoutes.use("*", requireAuth);

projectsRoutes.get("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	return c.json({ projects: await repo(c.env).projects.list(user.id) });
});

projectsRoutes.post("/", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as { name?: string; description?: string };
	const name = body.name?.trim();
	if (!name) throw badRequest("name 必填");
	const project = await repo(c.env).projects.create({
		user_id: user.id,
		name,
		description: body.description,
	});
	return c.json({ project });
});

projectsRoutes.patch("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const project = await r.projects.findById(c.req.param("id"));
	if (!project) throw notFound("项目不存在");
	if (project.user_id !== user.id) throw forbidden();
	const body = (await c.req.json()) as {
		name?: string;
		description?: string;
		status?: string;
	};
	const updated = await r.projects.update(project.id, {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.description !== undefined ? { description: body.description } : {}),
		...(body.status !== undefined ? { status: body.status } : {}),
	});
	return c.json({ project: updated });
});

projectsRoutes.delete("/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const r = repo(c.env);
	const project = await r.projects.findById(c.req.param("id"));
	if (!project) throw notFound("项目不存在");
	if (project.user_id !== user.id) throw forbidden();
	await r.projects.delete(project.id);
	return c.json({ ok: true });
});
