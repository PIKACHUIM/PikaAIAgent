import { useState } from "react";
import {
	Badge,
	Box,
	Button,
	Code,
	HStack,
	Heading,
	Input,
	Spacer,
	Spinner,
	Text,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, redirect } from "react-router";
import { api } from "~/client";
import { mapUser } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { useModelsStore } from "~/stores/models";
import { useConnectionStore } from "~/stores/connection";
import { toaster } from "~/components/ui/toaster";

/** 免登录模式没有云端账号，设置页直接去连接设置 */
export function clientLoader() {
	if (useAuthStore.getState().guest) return redirect("/connect");
	return null;
}

function formatMicros(micros: number): string {
	return `¥${(micros / 1_000_000).toFixed(4)}`;
}

export default function Settings() {
	const user = useAuthStore((s) => s.user);
	const updateUser = useAuthStore((s) => s.updateUser);
	const queryClient = useQueryClient();

	const { disabledModels, toggleEnabled, selectedModel, selectModel } =
		useModelsStore();
	const activeConnection = useConnectionStore((s) =>
		s.profiles.find((p) => p.id === s.activeId),
	);

	const { data: me } = useQuery({ queryKey: ["me"], queryFn: api.me });
	const { data: modelsRes } = useQuery({ queryKey: ["models"], queryFn: api.models });
	const { data: usage } = useQuery({ queryKey: ["usage"], queryFn: () => api.usage(30) });
	const { data: keys, refetch: refetchKeys } = useQuery({
		queryKey: ["api-keys"],
		queryFn: api.listApiKeys,
	});
	const { data: subs } = useQuery({
		queryKey: ["subscriptions"],
		queryFn: api.subscriptions,
	});

	const [username, setUsername] = useState("");
	const [newKeyName, setNewKeyName] = useState("");
	const [createdKey, setCreatedKey] = useState<string | null>(null);
	const [redeemCode, setRedeemCode] = useState("");

	const saveProfile = useMutation({
		mutationFn: () => api.updateMe({ username: username || undefined }),
		onSuccess: (res) => {
			updateUser(mapUser(res.user));
			setUsername("");
			toaster.success({ title: "已保存" });
		},
		onError: (e: Error) => toaster.error({ title: "保存失败", description: e.message }),
	});

	const createKey = useMutation({
		mutationFn: () => api.createApiKey({ name: newKeyName || undefined }),
		onSuccess: (res) => {
			setCreatedKey(res.key);
			setNewKeyName("");
			refetchKeys();
		},
		onError: (e: Error) => toaster.error({ title: "创建失败", description: e.message }),
	});

	const deleteKey = useMutation({
		mutationFn: (id: string) => api.deleteApiKey(id),
		onSuccess: () => refetchKeys(),
	});

	const redeem = useMutation({
		mutationFn: () => api.redeem(redeemCode.trim()),
		onSuccess: () => {
			setRedeemCode("");
			toaster.success({ title: "兑换成功" });
			queryClient.invalidateQueries({ queryKey: ["me"] });
		},
		onError: (e: Error) => toaster.error({ title: "兑换失败", description: e.message }),
	});

	if (!user) {
		return (
			<VStack p={8}>
				<Text>请先登录</Text>
				<Link to="/signin">
					<Button>去登录</Button>
				</Link>
			</VStack>
		);
	}

	return (
		<VStack align="stretch" gap={6} p={{ base: 4, md: 8 }} maxW="5xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">设置</Heading>
				<Link to="/">
					<Button variant="ghost" size="sm">
						返回对话
					</Button>
				</Link>
			</HStack>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					账户
				</Heading>
				<Text fontSize="sm" color="fg.muted">
					{user.email} · {user.role === "admin" ? "管理员" : "普通用户"} · 余额{" "}
					{formatMicros(me?.user.balance_micros ?? user.balanceMicros)} · 倍率{" "}
					{me?.rate_multiplier ?? 1}
				</Text>
				<HStack mt={3}>
					<Input
						size="sm"
						placeholder={user.username}
						value={username}
						onChange={(e) => setUsername(e.target.value)}
					/>
					<Button size="sm" onClick={() => saveProfile.mutate()}>
						修改用户名
					</Button>
				</HStack>
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={1}>
					连接方式
				</Heading>
				<Text fontSize="sm" color="fg.muted" mb={2}>
					{activeConnection
						? `当前：${activeConnection.label}（${activeConnection.mode}）· ${activeConnection.baseUrl || "Sahayi 同源"}`
						: "当前：Sahayi 云端（登录后可用）"}
				</Text>
				<Link to="/connect">
					<Button size="sm" variant="outline">
						管理连接 / 切换 API
					</Button>
				</Link>
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={1}>
					模型
				</Heading>
				<Text fontSize="xs" color="fg.muted" mb={3}>
					关闭后不会出现在对话模型列表中；点击「设为当前」切换默认模型。
				</Text>
				<VStack align="stretch" gap={2}>
					{(modelsRes?.models ?? []).map((m) => {
						const enabled = !disabledModels.includes(m.name);
						return (
							<HStack key={m.name} justify="space-between" borderBottomWidth={1} py={1}>
								<VStack align="start" gap={0}>
									<Text fontSize="sm">
										{m.display_name || m.name}
										{selectedModel === m.name && (
											<Badge ml={2} colorPalette="blue">
												当前
											</Badge>
										)}
									</Text>
									<Text fontSize="xs" color="fg.muted">
										输入 {formatMicros(m.input_price_per_m_tokens_micros)}/M · 输出{" "}
										{formatMicros(m.output_price_per_m_tokens_micros)}/M
										{m.per_request_price_micros != null
											? ` · 每次 ${formatMicros(m.per_request_price_micros)}`
											: ""}
									</Text>
								</VStack>
								<HStack>
									<Button size="xs" variant="outline" onClick={() => selectModel(m.name)}>
										设为当前
									</Button>
									<Button
										size="xs"
										variant={enabled ? "subtle" : "ghost"}
										onClick={() => toggleEnabled(m.name)}
									>
										{enabled ? "停用" : "启用"}
									</Button>
								</HStack>
							</HStack>
						);
					})}
					{(modelsRes?.models ?? []).length === 0 && (
						<Text fontSize="sm" color="fg.muted">
							暂无模型，请联系管理员配置渠道与模型。
						</Text>
					)}
				</VStack>
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					API Key
				</Heading>
				<Text fontSize="xs" color="fg.muted" mb={3}>
					用于本地客户端或第三方工具调用 /v1 接口（OpenAI 兼容）。
				</Text>
				<HStack mb={3}>
					<Input
						size="sm"
						placeholder="密钥名称"
						value={newKeyName}
						onChange={(e) => setNewKeyName(e.target.value)}
					/>
					<Button size="sm" onClick={() => createKey.mutate()}>
						生成密钥
					</Button>
				</HStack>
				{createdKey && (
					<Box bg="bg.muted" p={3} rounded="lg" mb={3}>
						<Text fontSize="xs" mb={1}>
							请立即保存，此密钥只显示一次：
						</Text>
						<Code fontSize="sm" wordBreak="break-all">
							{createdKey}
						</Code>
					</Box>
				)}
				<VStack align="stretch" gap={2}>
					{(keys?.keys ?? []).map((k) => (
						<HStack key={k.id} justify="space-between">
							<VStack align="start" gap={0}>
								<Text fontSize="sm">{k.name}</Text>
								<Text fontSize="xs" color="fg.muted">
									{k.prefix}… · {k.status} · 创建于{" "}
									{k.created_at.slice(0, 10)}
								</Text>
							</VStack>
							<Button
								size="xs"
								variant="ghost"
								colorPalette="red"
								onClick={() => deleteKey.mutate(k.id)}
							>
								删除
							</Button>
						</HStack>
					))}
				</VStack>
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					用量（近 30 天）
				</Heading>
				{usage ? (
					<Text fontSize="sm">
						请求 {usage.summary.requests} 次 · 输入 {usage.summary.total_request_tokens} tokens ·
						输出 {usage.summary.total_response_tokens} tokens · 消耗{" "}
						{formatMicros(usage.summary.total_cost_micros)}
					</Text>
				) : (
					<Spinner size="sm" />
				)}
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					订阅与兑换
				</Heading>
				{(subs?.subscriptions ?? []).length > 0 ? (
					<VStack align="stretch" gap={1} mb={3}>
						{subs?.subscriptions.map((s) => (
							<Text key={s.id} fontSize="sm">
								套餐 {s.plan_id} · 到期 {s.expires_at.slice(0, 10)} · 剩余额度{" "}
								{formatMicros(s.remaining_quota_micros)}
							</Text>
						))}
					</VStack>
				) : (
					<Text fontSize="sm" color="fg.muted" mb={3}>
						暂无有效订阅
					</Text>
				)}
				<HStack>
					<Input
						size="sm"
						placeholder="兑换码"
						value={redeemCode}
						onChange={(e) => setRedeemCode(e.target.value)}
					/>
					<Button
						size="sm"
						disabled={!redeemCode.trim()}
						onClick={() => redeem.mutate()}
					>
						兑换
					</Button>
					<Spacer />
					<Link to="/recharge">
						<Button size="sm" variant="outline">
							充值 / 购买套餐
						</Button>
					</Link>
				</HStack>
			</Box>

			{user.role === "admin" && (
				<Box borderWidth={1} rounded="2xl" p={4}>
					<Heading size="sm" mb={2}>
						管理员
					</Heading>
					<Link to="/admin">
						<Button size="sm">进入管理后台</Button>
					</Link>
				</Box>
			)}
		</VStack>
	);
}
