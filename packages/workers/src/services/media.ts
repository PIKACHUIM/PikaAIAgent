/**
 * 媒体生成：图片（OpenAI 兼容）与视频（MiniMax / xAI）
 * 结果写入 R2 / S3，并登记到 files 表
 */

import type { AppEnv } from "../env";
import type { User } from "../db/types";
import { repo } from "../middleware/auth";
import { ApiError, notFound } from "../lib/api-error";
import { getStorage } from "../lib/storage";
import { callUpstream, resolveUpstream, toUpstreamError } from "./upstream";

const MIME_EXT: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"video/mp4": "mp4",
	"video/webm": "webm",
};

export function publicFileUrl(env: AppEnv, key: string): string {
	return getStorage(env).url(key);
}

/** 写入对象存储并登记文件 */
export async function storeBytes(
	env: AppEnv,
	userId: string,
	bytes: ArrayBuffer | Uint8Array,
	contentType: string,
	fileName: string,
): Promise<string> {
	const ext = MIME_EXT[contentType] ?? "bin";
	const key = `media/${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
	await getStorage(env).put(key, bytes, contentType);
	const url = publicFileUrl(env, key);
	await repo(env).files.create({
		url,
		mime_type: contentType,
		file_name: fileName,
		size: bytes.byteLength,
		user_id: userId,
	});
	return url;
}

/** 下载远端资源并转存 */
export async function storeUrl(
	env: AppEnv,
	userId: string,
	url: string,
	contentType: string,
	fileName: string,
): Promise<string> {
	const res = await fetch(url);
	if (!res.ok) {
		throw new ApiError(502, "download_failed", `下载生成结果失败：${res.status}`);
	}
	const buf = await res.arrayBuffer();
	const mime = res.headers.get("content-type")?.split(";")[0] ?? contentType;
	return storeBytes(env, userId, buf, mime, fileName);
}

/* ------------------------------- 图片 ------------------------------- */

export interface ImageRequest {
	model: string;
	prompt: string;
	n?: number;
	size?: string;
	responseFormat?: "url" | "b64_json";
}

export interface ImageResult {
	urls: string[];
	revisedPrompt?: string;
}

export async function generateImages(
	env: AppEnv,
	user: User,
	req: ImageRequest,
): Promise<ImageResult> {
	const upstream = await resolveUpstream(env, req.model);
	const base = upstream.baseUrl.replace(/\/v1\/?$/, "");
	const res = await callUpstream({
		baseUrl: base,
		apiKey: upstream.apiKey,
		path: "/v1/images/generations",
		body: {
			model: upstream.model.name,
			prompt: req.prompt,
			n: req.n ?? 1,
			size: req.size ?? "1024x1024",
			response_format: req.responseFormat ?? "b64_json",
		},
	});
	if (!res.ok) throw await toUpstreamError(res, "图片生成");

	const data = (await res.json()) as {
		data?: Array<{ url?: string; b64_json?: string }>;
		revised_prompt?: string;
	};
	const items = data.data ?? [];
	if (items.length === 0) throw new ApiError(502, "empty_result", "上游未返回图片");

	const urls: string[] = [];
	for (const item of items) {
		if (item.b64_json) {
			const binary = Uint8Array.from(atob(item.b64_json), (ch) => ch.charCodeAt(0));
			urls.push(
				await storeBytes(env, user.id, binary, "image/png", `image-${Date.now()}.png`),
			);
		} else if (item.url) {
			urls.push(
				await storeUrl(env, user.id, item.url, "image/png", `image-${Date.now()}.png`),
			);
		}
	}
	return { urls, revisedPrompt: data.revised_prompt };
}

/* ------------------------------- 视频 ------------------------------- */

export interface VideoRequest {
	model: string;
	prompt: string;
	duration?: number;
	aspectRatio?: string;
}

export interface VideoStart {
	taskId: string;
	provider: "minimax" | "xai";
	baseUrl: string;
}

export interface VideoPollResult {
	status: "running" | "succeeded" | "failed";
	url?: string;
	error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function videoProvider(type: string): "minimax" | "xai" | null {
	const t = type.toLowerCase();
	if (t.includes("minimax")) return "minimax";
	if (t.includes("xai") || t.includes("grok")) return "xai";
	return null;
}

/** 提交视频任务，返回上游任务 ID */
export async function startVideo(
	env: AppEnv,
	modelName: string,
	req: Omit<VideoRequest, "model">,
): Promise<VideoStart> {
	const upstream = await resolveUpstream(env, modelName);
	const provider = videoProvider(upstream.channel.type);
	if (!provider) {
		throw new ApiError(
			400,
			"unsupported_provider",
			`渠道 ${upstream.channel.name} 暂不支持视频生成`,
		);
	}
	const base = upstream.baseUrl.replace(/\/+$/, "");
	const body = JSON.stringify({
		model: upstream.model.name,
		prompt: req.prompt,
		duration: req.duration ?? 6,
		...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
	});

	if (provider === "minimax") {
		const res = await fetch(`${base}/video_generation`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${upstream.apiKey}`,
			},
			body,
		});
		if (!res.ok) throw await toUpstreamError(res, "视频生成");
		const data = (await res.json()) as {
			task_id?: string;
			base_resp?: { status_code?: number; status_msg?: string };
		};
		if (data.base_resp?.status_code && data.base_resp.status_code !== 0) {
			throw new ApiError(502, "upstream_error", data.base_resp.status_msg ?? "MiniMax 错误");
		}
		if (!data.task_id) throw new ApiError(502, "empty_result", "MiniMax 未返回 task_id");
		return { taskId: data.task_id, provider, baseUrl: base };
	}

	const root = base.endsWith("/v1") ? base : `${base}/v1`;
	const res = await fetch(`${root}/videos/generations`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${upstream.apiKey}`,
		},
		body,
	});
	if (!res.ok) throw await toUpstreamError(res, "视频生成");
	const data = (await res.json()) as { request_id?: string; id?: string };
	const taskId = data.request_id ?? data.id;
	if (!taskId) throw new ApiError(502, "empty_result", "xAI 未返回 request_id");
	return { taskId, provider, baseUrl: root };
}

/** 查询一次视频任务状态 */
export async function pollVideo(
	env: AppEnv,
	modelName: string,
	task: VideoStart,
): Promise<VideoPollResult> {
	const upstream = await resolveUpstream(env, modelName);
	const auth = { authorization: `Bearer ${upstream.apiKey}` };

	if (task.provider === "minimax") {
		const q = await fetch(`${task.baseUrl}/query/video_generation?task_id=${task.taskId}`, {
			headers: auth,
		});
		const qd = (await q.json()) as { status?: string; file_id?: string };
		if (qd.status === "Fail") return { status: "failed", error: "MiniMax 生成失败" };
		if (qd.status === "Success" && qd.file_id) {
			const fr = await fetch(`${task.baseUrl}/files/retrieve?file_id=${qd.file_id}`, {
				headers: auth,
			});
			const fd = (await fr.json()) as { file?: { download_url?: string } };
			return fd.file?.download_url
				? { status: "succeeded", url: fd.file.download_url }
				: { status: "failed", error: "未返回下载地址" };
		}
		return { status: "running" };
	}

	const q = await fetch(`${task.baseUrl}/videos/${task.taskId}`, { headers: auth });
	if (!q.ok) return { status: "running" };
	const qd = (await q.json()) as {
		status?: string;
		video?: { url?: string };
		url?: string;
	};
	const url = qd.video?.url ?? qd.url;
	if (qd.status === "completed" && url) return { status: "succeeded", url };
	if (qd.status === "failed") return { status: "failed", error: "视频生成失败" };
	return { status: "running" };
}

/** 同步生成视频（内部轮询，供 /v1 网关使用） */
export async function generateVideo(
	env: AppEnv,
	user: User,
	req: VideoRequest,
): Promise<{ url: string; taskId?: string }> {
	const task = await startVideo(env, req.model, req);
	for (let i = 0; i < 90; i++) {
		await sleep(5000);
		const result = await pollVideo(env, req.model, task);
		if (result.status === "failed") {
			throw new ApiError(502, "upstream_error", result.error ?? "视频生成失败");
		}
		if (result.status === "succeeded" && result.url) {
			const url = await storeUrl(
				env,
				user.id,
				result.url,
				"video/mp4",
				`video-${Date.now()}.mp4`,
			);
			return { url, taskId: task.taskId };
		}
	}
	throw new ApiError(504, "timeout", "视频生成超时");
}

/** 校验模型能力 */
export async function assertCapability(
	env: AppEnv,
	modelName: string,
	capability: "chat" | "image" | "video",
): Promise<void> {
	const model = await repo(env).models.findByName(modelName);
	if (!model) throw notFound(`模型 ${modelName} 不存在`);
	if (!model.enabled) throw new ApiError(403, "model_disabled", `模型 ${modelName} 已停用`);
	let caps: Record<string, boolean> = { chat: true };
	try {
		caps = JSON.parse(model.capabilities) as Record<string, boolean>;
	} catch {
		/* ignore */
	}
	if (!caps[capability]) {
		throw new ApiError(400, "capability_mismatch", `模型 ${modelName} 不支持 ${capability}`);
	}
}
