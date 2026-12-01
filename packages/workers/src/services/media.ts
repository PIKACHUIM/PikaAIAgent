/**
 * 媒体生成服务：图片（OpenAI 兼容）与视频（MiniMax / Grok）
 * 生成结果写入 R2，并登记到 files 表
 */

import type { AppEnv } from "../env";
import type { User } from "../db/types";
import { repo } from "../middleware/auth";
import { ApiError, notFound } from "../lib/api-error";
import { callUpstream, resolveUpstream, toUpstreamError } from "./upstream";

const MIME_EXT: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"video/mp4": "mp4",
	"video/webm": "webm",
};

export function publicFileUrl(env: AppEnv, key: string): string {
	const cdn = env.BUCKET_CDN?.replace(/\/+$/, "");
	return cdn ? `${cdn}/${key}` : `/api/files/raw/${key}`;
}

/** 把二进制写入 R2 并登记文件 */
export async function storeBytes(
	env: AppEnv,
	userId: string,
	bytes: ArrayBuffer | Uint8Array,
	contentType: string,
	fileName: string,
): Promise<string> {
	const ext = MIME_EXT[contentType] ?? "bin";
	const key = `media/${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
	await env.BUCKET.put(key, bytes, {
		httpMetadata: { contentType },
	});
	const url = publicFileUrl(env, key);
	await repo(env).files.create({
		url,
		mime_type: contentType,
		file_name: fileName,
		size: bytes instanceof Uint8Array ? bytes.byteLength : bytes.byteLength,
		user_id: userId,
	});
	return url;
}

/** 下载远端资源并转存 R2 */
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

/** 图片生成（OpenAI / DALL·E / gpt-image-1 等兼容接口） */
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
	if (items.length === 0) {
		throw new ApiError(502, "empty_result", "上游未返回图片");
	}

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

export interface VideoRequest {
	model: string;
	prompt: string;
	duration?: number;
	aspectRatio?: string;
}

export interface VideoResult {
	url: string;
	taskId?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 视频生成：按渠道类型分派 MiniMax / xAI(Grok) */
export async function generateVideo(
	env: AppEnv,
	user: User,
	req: VideoRequest,
): Promise<VideoResult> {
	const upstream = await resolveUpstream(env, req.model);
	const type = upstream.channel.type.toLowerCase();

	if (type.includes("minimax")) {
		return generateVideoMiniMax(env, user, upstream, req);
	}
	if (type.includes("xai") || type.includes("grok")) {
		return generateVideoXai(env, user, upstream, req);
	}
	throw new ApiError(
		400,
		"unsupported_provider",
		`渠道 ${upstream.channel.name} 暂不支持视频生成`,
	);
}

async function generateVideoMiniMax(
	env: AppEnv,
	user: User,
	upstream: Awaited<ReturnType<typeof resolveUpstream>>,
	req: VideoRequest,
): Promise<VideoResult> {
	const base = upstream.baseUrl.replace(/\/+$/, "");
	const create = await fetch(`${base}/video_generation`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${upstream.apiKey}`,
		},
		body: JSON.stringify({
			model: upstream.model.name,
			prompt: req.prompt,
			duration: req.duration ?? 6,
			...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
		}),
	});
	if (!create.ok) throw await toUpstreamError(create, "视频生成");

	const created = (await create.json()) as {
		task_id?: string;
		base_resp?: { status_code?: number; status_msg?: string };
	};
	if (created.base_resp?.status_code && created.base_resp.status_code !== 0) {
		throw new ApiError(502, "upstream_error", created.base_resp.status_msg ?? "MiniMax 错误");
	}
	const taskId = created.task_id;
	if (!taskId) throw new ApiError(502, "empty_result", "MiniMax 未返回 task_id");

	let fileId: string | null = null;
	for (let i = 0; i < 120; i++) {
		await sleep(5000);
		const q = await fetch(`${base}/query/video_generation?task_id=${taskId}`, {
			headers: { authorization: `Bearer ${upstream.apiKey}` },
		});
		const qd = (await q.json()) as { status?: string; file_id?: string };
		if (qd.status === "Success" && qd.file_id) {
			fileId = qd.file_id;
			break;
		}
		if (qd.status === "Fail") throw new ApiError(502, "upstream_error", "MiniMax 视频生成失败");
	}
	if (!fileId) throw new ApiError(504, "timeout", "视频生成超时");

	const fr = await fetch(`${base}/files/retrieve?file_id=${fileId}`, {
		headers: { authorization: `Bearer ${upstream.apiKey}` },
	});
	const fd = (await fr.json()) as { file?: { download_url?: string } };
	const downloadUrl = fd.file?.download_url;
	if (!downloadUrl) throw new ApiError(502, "empty_result", "MiniMax 未返回下载地址");

	const url = await storeUrl(env, user.id, downloadUrl, "video/mp4", `video-${Date.now()}.mp4`);
	return { url, taskId };
}

async function generateVideoXai(
	env: AppEnv,
	user: User,
	upstream: Awaited<ReturnType<typeof resolveUpstream>>,
	req: VideoRequest,
): Promise<VideoResult> {
	const base = upstream.baseUrl.replace(/\/+$/, "");
	const root = base.endsWith("/v1") ? base : `${base}/v1`;
	const create = await fetch(`${root}/videos/generations`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${upstream.apiKey}`,
		},
		body: JSON.stringify({
			model: upstream.model.name,
			prompt: req.prompt,
			duration: req.duration ?? 6,
			...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
		}),
	});
	if (!create.ok) throw await toUpstreamError(create, "视频生成");

	const created = (await create.json()) as { request_id?: string; id?: string };
	const requestId = created.request_id ?? created.id;
	if (!requestId) throw new ApiError(502, "empty_result", "xAI 未返回 request_id");

	for (let i = 0; i < 120; i++) {
		await sleep(5000);
		const q = await fetch(`${root}/videos/${requestId}`, {
			headers: { authorization: `Bearer ${upstream.apiKey}` },
		});
		if (!q.ok) continue;
		const qd = (await q.json()) as {
			status?: string;
			video?: { url?: string };
			url?: string;
		};
		const videoUrl = qd.video?.url ?? qd.url;
		if (qd.status === "completed" && videoUrl) {
			const url = await storeUrl(env, user.id, videoUrl, "video/mp4", `video-${Date.now()}.mp4`);
			return { url, taskId: requestId };
		}
		if (qd.status === "failed") throw new ApiError(502, "upstream_error", "视频生成失败");
	}
	throw new ApiError(504, "timeout", "视频生成超时");
}

/** 校验模型是否具备某能力 */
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
