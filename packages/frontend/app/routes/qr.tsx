/**
 * 浏览器扫码授权页
 *
 * 桌面端 / 移动端 APP 展示的二维码内容是这个地址；用户用手机扫码后，
 * 在浏览器里（已登录 Sahayi 账号）确认，APP 轮询到 CONFIRMED 后即可拿到 token。
 */

import {
	Box,
	Button,
	Center,
	Code,
	Heading,
	Icon,
	Spinner,
	Text,
	VStack,
} from "@chakra-ui/react";
import { Link, useSearchParams } from "react-router";
import { useEffect, useState } from "react";
import { LuCircleCheck, LuCircleAlert, LuLogIn } from "react-icons/lu";
import { authClient } from "~/client";
import { useAuthStore } from "~/stores/auth";

type Phase = "idle" | "running" | "done" | "error";

/** 同一个二维码只确认一次（StrictMode 下 effect 会跑两遍） */
const confirmCache = new Map<string, Promise<void>>();

function confirmQrOnce(content: string): Promise<void> {
	const cached = confirmCache.get(content);
	if (cached) return cached;
	const promise = authClient
		.confirmQrCodeLogin({ qrCodeId: content })
		.then(() => undefined)
		.catch((error) => {
			confirmCache.delete(content);
			throw error;
		});
	confirmCache.set(content, promise);
	return promise;
}

export default function QrAuthorize() {
	const [searchParams] = useSearchParams();
	const content = (searchParams.get("c") ?? "").trim();
	const token = useAuthStore((state) => state.token);

	const [phase, setPhase] = useState<Phase>("idle");
	const [message, setMessage] = useState("");
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (!content || !token) return;
		let cancelled = false;
		setPhase("running");
		confirmQrOnce(content).then(
			() => {
				if (cancelled) return;
				setPhase("done");
				setMessage("已确认登录，请返回 APP");
			},
			(error: unknown) => {
				if (cancelled) return;
				setPhase("error");
				setMessage(error instanceof Error ? error.message : String(error));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [content, token, attempt]);

	const loginHref = `/signin?next=${encodeURIComponent(
		`/qr?c=${content}`,
	)}`;

	return (
		<Center h="dvh" p={4}>
			<VStack
				gap={5}
				maxW="md"
				w="full"
				borderWidth={1}
				borderColor="border.muted"
				rounded="2xl"
				p={8}
				textAlign="center"
			>
				<Heading size="lg">Sahayi 扫码登录</Heading>

				{!content && (
					<>
						<Icon as={LuCircleAlert} boxSize={10} color="fg.error" />
						<Text color="fg.muted">二维码内容无效，请回到 APP 重新获取。</Text>
					</>
				)}

				{content && !token && (
					<>
						<Icon as={LuLogIn} boxSize={10} color="fg.muted" />
						<Text>
							请先在浏览器登录 Sahayi 账号，登录后会自动确认这次扫码。
						</Text>
						<Button asChild w="full">
							<Link to={loginHref}>去登录</Link>
						</Button>
					</>
				)}

				{content && token && phase === "running" && (
					<>
						<Spinner size="lg" />
						<Text color="fg.muted">正在确认登录…</Text>
					</>
				)}

				{content && token && phase === "done" && (
					<>
						<Icon as={LuCircleCheck} boxSize={10} color="green.500" />
						<Text fontWeight="medium">{message}</Text>
						<Text fontSize="sm" color="fg.muted">
							可以直接关闭此页面，APP 会自动完成登录。
						</Text>
					</>
				)}

				{content && token && phase === "error" && (
					<>
						<Icon as={LuCircleAlert} boxSize={10} color="fg.error" />
						<Text color="fg.error">{message}</Text>
						<Button w="full" onClick={() => setAttempt((n) => n + 1)}>
							重试
						</Button>
						<Text fontSize="xs" color="fg.muted">
							如果提示二维码已失效，请回到 APP 重新获取。
						</Text>
					</>
				)}

				{content && token && (
					<Box pt={2}>
						<Code fontSize="xs">c={content.slice(0, 12)}…</Code>
					</Box>
				)}
			</VStack>
		</Center>
	);
}
