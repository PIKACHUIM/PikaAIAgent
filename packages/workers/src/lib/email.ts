/**
 * 邮件发送：优先 Cloudflare Email Service（EMAIL 绑定），其次 Plunk REST API；都未配置时仅打印日志
 */

import type { AppEnv } from "../env";

export interface MailOptions {
	to: string;
	subject: string;
	html: string;
}

export async function sendMail(env: AppEnv, opts: MailOptions): Promise<void> {
	const from = env.MAIL_FROM ?? "noreply@pika.ai";
	const name = env.APP_NAME ?? "Pika AI";

	if (env.EMAIL) {
		try {
			await env.EMAIL.send({
				to: opts.to,
				from: { email: from, name },
				subject: opts.subject,
				html: opts.html,
				text: opts.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
			});
			return;
		} catch (err) {
			console.error("[Mail] send_email 发送失败", err);
			if (!env.PLUNK_API_KEY) return;
		}
	}

	if (!env.PLUNK_API_KEY) {
		console.log(`[Mail:dev] to=${opts.to} subject=${opts.subject}\n${opts.html}`);
		return;
	}
	const res = await fetch("https://api.useplunk.com/v1/send", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${env.PLUNK_API_KEY}`,
		},
		body: JSON.stringify({
			to: opts.to,
			subject: opts.subject,
			body: opts.html,
			from,
			name,
		}),
	});
	if (!res.ok) {
		console.error("[Mail] 发送失败", res.status, await res.text());
	}
}

function codeTemplate(title: string, code: string, appName: string): string {
	return `<div style="font-family:system-ui,-apple-system,sans-serif;line-height:1.6;color:#111">
  <h2>${title}</h2>
  <p>你的验证码是：</p>
  <p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#2563eb;text-align:center;margin:24px 0">${code}</p>
  <p>验证码 10 分钟内有效。若非本人操作请忽略本邮件。</p>
  <p style="color:#666">— ${appName}</p>
</div>`;
}

export async function sendVerificationCode(
	env: AppEnv,
	email: string,
	code: string,
	type: "signup" | "signin" | "reset",
): Promise<void> {
	const appName = env.APP_NAME ?? "Pika AI";
	await sendMail(env, {
		to: email,
		subject: `${appName} ${type === "signup" ? "注册验证码" : "登录验证码"}`,
		html: codeTemplate(type === "signup" ? "欢迎注册" : type === "reset" ? "重置密码" : "登录验证", code, appName),
	});
}
