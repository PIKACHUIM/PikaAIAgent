/**
 * 媒体路由：/api/media/*
 */

import { Hono } from "hono";
import type { HonoApp } from "../types/hono";
import { repo, requireAuth } from "../middleware/auth";
import { badRequest, unauthorized } from "../lib/api-error";
import {
	assertCanSpend,
	chargeUsage,
	computeCostMicros,
	getRateMultiplier,
} from "../services/billing";
import { assertCapability, generateImages } from "../services/media";
import { createVideoJob, getJobForUser } from "../services/media-jobs";

export const mediaRoutes = new Hono<HonoApp>();

mediaRoutes.use("*", requireAuth);

mediaRoutes.post("/images", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		model?: string;
		prompt?: string;
		n?: number;
		size?: string;
	};
	if (!body.prompt) throw badRequest("缺少 prompt");
	const modelName = body.model;
	if (!modelName) throw badRequest("缺少 model");

	await assertCanSpend(c.env, user);
	await assertCapability(c.env, modelName, "image");
	const r = repo(c.env);
	const model = await r.models.findByName(modelName);
	if (!model) throw badRequest("模型不存在");

	const result = await generateImages(c.env, user, {
		model: modelName,
		prompt: body.prompt,
		n: body.n,
		size: body.size,
	});
	const multiplier = await getRateMultiplier(c.env, user);
	const cost = computeCostMicros(
		model,
		multiplier,
		{ promptTokens: 0, completionTokens: 0 },
		true,
	);
	await chargeUsage(c.env, user, {
		model,
		channelId: model.channel_id,
		promptTokens: 0,
		completionTokens: 0,
		costMicros: cost,
		apiKeyId: c.get("apiKeyId"),
	});
	return c.json({ urls: result.urls, cost_micros: cost });
});

mediaRoutes.post("/videos", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const body = (await c.req.json()) as {
		model?: string;
		prompt?: string;
		duration?: number;
		aspect_ratio?: string;
	};
	if (!body.prompt) throw badRequest("缺少 prompt");
	if (!body.model) throw badRequest("缺少 model");

	await assertCanSpend(c.env, user);
	await assertCapability(c.env, body.model, "video");
	const job = await createVideoJob(c.env, user, {
		model: body.model,
		prompt: body.prompt,
		duration: body.duration,
		aspectRatio: body.aspect_ratio,
	});
	return c.json({ job });
});

mediaRoutes.get("/jobs", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const limit = Math.min(Number(c.req.query("limit") ?? 30) || 30, 100);
	const jobs = await repo(c.env).mediaJobs.listByUser(user.id, { limit });
	return c.json({ jobs });
});

mediaRoutes.get("/jobs/:id", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const job = await getJobForUser(c.env, user, c.req.param("id"));
	return c.json({ job });
});

mediaRoutes.get("/library", async (c) => {
	const user = c.get("user");
	if (!user) throw unauthorized();
	const limit = Math.min(Number(c.req.query("limit") ?? 60) || 60, 200);
	const files = await repo(c.env).files.listByUser(user.id, { limit });
	return c.json({
		items: files.map((f) => ({
			id: f.id,
			url: f.url,
			file_name: f.file_name,
			mime_type: f.mime_type,
			size: f.size,
			created_at: f.created_at,
		})),
	});
});
