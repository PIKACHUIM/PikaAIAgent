/**
 * 对象存储抽象：Cloudflare R2（默认）或 S3 兼容服务（aws4fetch 签名）
 */

import { AwsClient } from "aws4fetch";
import type { AppEnv } from "../env";

export interface StoredObject {
	body: ReadableStream;
	contentType: string;
	etag: string;
}

export interface Storage {
	put(key: string, body: ArrayBuffer | Uint8Array, contentType: string): Promise<void>;
	get(key: string): Promise<StoredObject | null>;
	delete(key: string): Promise<void>;
	url(key: string): string;
}

class R2Storage implements Storage {
	constructor(private env: AppEnv) {}

	async put(key: string, body: ArrayBuffer | Uint8Array, contentType: string) {
		await this.env.BUCKET.put(key, body, { httpMetadata: { contentType } });
	}

	async get(key: string): Promise<StoredObject | null> {
		const obj = await this.env.BUCKET.get(key);
		if (!obj) return null;
		return {
			body: obj.body as ReadableStream,
			contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
			etag: obj.httpEtag,
		};
	}

	async delete(key: string) {
		await this.env.BUCKET.delete(key);
	}

	url(key: string): string {
		const cdn = this.env.BUCKET_CDN?.replace(/\/+$/, "");
		return cdn ? `${cdn}/${key}` : `/api/files/raw/${key}`;
	}
}

class S3Storage implements Storage {
	private client: AwsClient;
	private endpoint: string;
	private bucket: string;

	constructor(private env: AppEnv) {
		if (
			!env.S3_ENDPOINT ||
			!env.S3_BUCKET ||
			!env.S3_ACCESS_KEY_ID ||
			!env.S3_SECRET_ACCESS_KEY
		) {
			throw new Error("缺少 S3 配置（S3_ENDPOINT / S3_BUCKET / 密钥）");
		}
		this.endpoint = env.S3_ENDPOINT.replace(/\/+$/, "");
		this.bucket = env.S3_BUCKET;
		this.client = new AwsClient({
			accessKeyId: env.S3_ACCESS_KEY_ID,
			secretAccessKey: env.S3_SECRET_ACCESS_KEY,
			service: "s3",
			region: env.S3_REGION ?? "auto",
		});
	}

	private objectUrl(key: string): string {
		return `${this.endpoint}/${this.bucket}/${key}`;
	}

	async put(key: string, body: ArrayBuffer | Uint8Array, contentType: string) {
		const res = await this.client.fetch(this.objectUrl(key), {
			method: "PUT",
			body: body as BodyInit,
			headers: { "content-type": contentType },
		});
		if (!res.ok) {
			throw new Error(`S3 上传失败：${res.status} ${await res.text()}`);
		}
	}

	async get(key: string): Promise<StoredObject | null> {
		const res = await this.client.fetch(this.objectUrl(key), { method: "GET" });
		if (res.status === 404) return null;
		if (!res.ok || !res.body) {
			throw new Error(`S3 读取失败：${res.status}`);
		}
		return {
			body: res.body,
			contentType: res.headers.get("content-type") ?? "application/octet-stream",
			etag: res.headers.get("etag") ?? "",
		};
	}

	async delete(key: string) {
		await this.client.fetch(this.objectUrl(key), { method: "DELETE" });
	}

	url(key: string): string {
		const base = this.env.S3_PUBLIC_URL?.replace(/\/+$/, "");
		return base ? `${base}/${key}` : `/api/files/raw/${key}`;
	}
}

export function getStorage(env: AppEnv): Storage {
	const backend = (env.STORAGE_BACKEND ?? "r2").toLowerCase();
	return backend === "s3" ? new S3Storage(env) : new R2Storage(env);
}
