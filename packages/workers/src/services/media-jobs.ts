/**
 * 媒体异步任务：提交、查询、Cron 推进
 */

import type { AppEnv } from "../env";
import type { MediaJob, User } from "../db/types";
import { repo } from "../middleware/auth";
import { ApiError } from "../lib/api-error";
import { chargeUsage, computeCostMicros, getRateMultiplier } from "./billing";
import { pollVideo, startVideo, storeUrl, type VideoStart } from "./media";

export async function createVideoJob(
	env: AppEnv,
	user: User,
	req: { model: string; prompt: string; duration?: number; aspectRatio?: string },
): Promise<MediaJob> {
	const started = await startVideo(env, req.model, req);
	const model = await repo(env).models.findByName(req.model);
	return repo(env).mediaJobs.create({
		user_id: user.id,
		kind: "video",
		provider: started.provider,
		model: req.model,
		prompt: req.prompt,
		params: JSON.stringify({
			duration: req.duration,
			aspectRatio: req.aspectRatio,
			baseUrl: started.baseUrl,
		}),
		status: "running",
		provider_task_id: started.taskId,
		cost_micros: model?.per_request_price ?? 0,
	});
}

function taskOf(job: MediaJob): VideoStart | null {
	if (!job.provider_task_id) return null;
	try {
		const params = JSON.parse(job.params ?? "{}") as { baseUrl?: string };
		if (!params.baseUrl) return null;
		return {
			taskId: job.provider_task_id,
			provider: job.provider === "minimax" ? "minimax" : "xai",
			baseUrl: params.baseUrl,
		};
	} catch {
		return null;
	}
}

/** 推进单个任务，返回是否已终态 */
export async function advanceJob(env: AppEnv, job: MediaJob): Promise<boolean> {
	const r = repo(env);
	const task = taskOf(job);
	if (!task) {
		await r.mediaJobs.update(job.id, {
			status: "failed",
			error_message: "任务参数缺失",
		});
		return true;
	}

	const result = await pollVideo(env, job.model, task);
	if (result.status === "running") {
		if (job.status !== "running") {
			await r.mediaJobs.update(job.id, { status: "running" });
		}
		return false;
	}
	if (result.status === "failed" || !result.url) {
		await r.mediaJobs.update(job.id, {
			status: "failed",
			error_message: result.error ?? "生成失败",
		});
		return true;
	}

	const user = await r.users.findById(job.user_id);
	if (!user) {
		await r.mediaJobs.update(job.id, { status: "failed", error_message: "用户不存在" });
		return true;
	}

	const url = await storeUrl(env, user.id, result.url, "video/mp4", `video-${Date.now()}.mp4`);
	await r.mediaJobs.update(job.id, {
		status: "succeeded",
		result_url: url,
	});

	const model = await r.models.findByName(job.model);
	if (model) {
		const multiplier = await getRateMultiplier(env, user);
		const cost = computeCostMicros(
			model,
			multiplier,
			{ promptTokens: 0, completionTokens: 0 },
			true,
		);
		await chargeUsage(env, user, {
			model,
			channelId: model.channel_id,
			promptTokens: 0,
			completionTokens: 0,
			costMicros: cost,
		}).catch((err) => console.error("[MediaJob] 计费失败", err));
	}
	return true;
}

/** Cron：推进所有未完成任务 */
export async function processPendingJobs(env: AppEnv): Promise<number> {
	const jobs = await repo(env).mediaJobs.listPending(20);
	let advanced = 0;
	for (const job of jobs) {
		try {
			await advanceJob(env, job);
			advanced++;
		} catch (err) {
			console.error("[MediaJob] 处理失败", job.id, err);
			await repo(env).mediaJobs.update(job.id, {
				status: "failed",
				error_message: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return advanced;
}

/** 用户主动查询：必要时立即推进一次 */
export async function getJobForUser(
	env: AppEnv,
	user: User,
	jobId: string,
): Promise<MediaJob> {
	const r = repo(env);
	const job = await r.mediaJobs.findById(jobId);
	if (!job) throw new ApiError(404, "not_found", "任务不存在");
	if (job.user_id !== user.id && user.role !== "admin") {
		throw new ApiError(403, "forbidden", "无权查看该任务");
	}
	if (job.status === "queued" || job.status === "running") {
		await advanceJob(env, job).catch(() => undefined);
		return (await r.mediaJobs.findById(job.id))!;
	}
	return job;
}
