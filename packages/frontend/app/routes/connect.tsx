import { useState } from "react";
import {
	Badge,
	Box,
	Button,
	Code,
	Heading,
	HStack,
	Input,
	Text,
	VStack,
} from "@chakra-ui/react";
import { Link, useNavigate } from "react-router";
import {
	newProfileId,
	useConnectionStore,
	type ConnectionMode,
	type ConnectionProfile,
} from "~/stores/connection";
import { sub2apiListKeys, sub2apiLogin } from "~/lib/provider";
import { refreshProviderModels } from "~/client";
import { setApiBase } from "~/lib/api";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";

const MODES: Array<{ key: ConnectionMode; label: string; desc: string }> = [
	{ key: "local", label: "免登录直连", desc: "填写任意 OpenAI 兼容接口地址与 API Key" },
	{ key: "sub2api", label: "登录 sub2api", desc: "登录后选择密钥，自动拉取可用模型" },
	{ key: "sahayi", label: "登录 Sahayi 云端", desc: "使用云端账号、额度与管理员配置" },
];

export default function Connect() {
	const navigate = useNavigate();
	const { profiles, activeId, setActive, upsert, update, remove } = useConnectionStore();
	const authUser = useAuthStore((s) => s.user);

	const [mode, setMode] = useState<ConnectionMode>("local");
	const [label, setLabel] = useState("");
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);

	async function handleCreate() {
		setBusy(true);
		try {
			const profile: ConnectionProfile = {
				id: newProfileId(),
				mode,
				label: label.trim() || MODES.find((m) => m.key === mode)!.label,
				baseUrl: baseUrl.replace(/\/+$/, ""),
				apiKey: mode === "local" ? apiKey.trim() : undefined,
				createdAt: new Date().toISOString(),
			};

			if (mode === "sub2api") {
				if (!baseUrl || !email || !password) {
					throw new Error("请填写地址、邮箱与密码");
				}
				const session = await sub2apiLogin({ baseUrl, email, password });
				const keys = await sub2apiListKeys({
					baseUrl,
					accessToken: session.accessToken,
				});
				if (keys.length === 0) throw new Error("该账号下没有可用密钥");
				profile.sub2api = {
					accessToken: session.accessToken,
					refreshToken: session.refreshToken,
					email,
					keys,
					selectedKeyId: keys[0].id,
				};
			}

			if (mode === "sahayi") {
				if (!baseUrl) throw new Error("请填写 Sahayi 云端地址");
				setApiBase(baseUrl);
			}

			upsert(profile);
			setActive(profile.id);
			if (mode !== "sahayi") await refreshProviderModels(profile);
			toaster.success({ title: "连接已保存" });
			if (mode === "sahayi" && !authUser) navigate("/signin");
		} catch (err) {
			toaster.error({
				title: "连接失败",
				description: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setBusy(false);
		}
	}

	async function selectKey(profile: ConnectionProfile, keyId: string) {
		update(profile.id, {
			sub2api: profile.sub2api
				? { ...profile.sub2api, selectedKeyId: keyId }
				: undefined,
		});
		const next = {
			...profile,
			sub2api: profile.sub2api
				? { ...profile.sub2api, selectedKeyId: keyId }
				: undefined,
		};
		try {
			await refreshProviderModels(next);
			toaster.success({ title: "密钥已切换，模型已刷新" });
		} catch (err) {
			toaster.error({
				title: "刷新模型失败",
				description: err instanceof Error ? err.message : String(err),
			});
		}
	}

	async function activate(profile: ConnectionProfile) {
		setActive(profile.id);
		if (profile.mode === "sahayi") {
			setApiBase(profile.baseUrl);
		} else {
			try {
				await refreshProviderModels(profile);
			} catch {
				toaster.error({ title: "该连接无法拉取模型，请检查配置" });
			}
		}
	}

	return (
		<VStack align="stretch" gap={6} p={{ base: 4, md: 8 }} maxW="4xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">连接设置</Heading>
				<Link to="/settings">
					<Button size="sm" variant="ghost">
						返回设置
					</Button>
				</Link>
			</HStack>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<HStack gap={2} mb={4} flexWrap="wrap">
					{MODES.map((m) => (
						<Button
							key={m.key}
							size="sm"
							variant={mode === m.key ? "solid" : "outline"}
							onClick={() => setMode(m.key)}
						>
							{m.label}
						</Button>
					))}
				</HStack>
				<Text fontSize="xs" color="fg.muted" mb={3}>
					{MODES.find((m) => m.key === mode)!.desc}
				</Text>
				<VStack align="stretch" gap={2}>
					<Input
						size="sm"
						placeholder="备注名称（可选）"
						value={label}
						onChange={(e) => setLabel(e.target.value)}
					/>
					<Input
						size="sm"
						placeholder="服务地址，例如 https://api.openai.com 或 https://sahayi.example.com"
						value={baseUrl}
						onChange={(e) => setBaseUrl(e.target.value)}
					/>
					{mode === "local" && (
						<Input
							size="sm"
							type="password"
							placeholder="API Key"
							value={apiKey}
							onChange={(e) => setApiKey(e.target.value)}
						/>
					)}
					{mode === "sub2api" && (
						<>
							<Input
								size="sm"
								placeholder="邮箱"
								value={email}
								onChange={(e) => setEmail(e.target.value)}
							/>
							<Input
								size="sm"
								type="password"
								placeholder="密码"
								value={password}
								onChange={(e) => setPassword(e.target.value)}
							/>
						</>
					)}
					<Button size="sm" alignSelf="start" disabled={busy} onClick={handleCreate}>
						{busy ? "连接中…" : "添加并启用"}
					</Button>
				</VStack>
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={3}>
					已保存的连接
				</Heading>
				{profiles.length === 0 && (
					<Text fontSize="sm" color="fg.muted">
						暂无连接，当前使用 Sahayi 云端（需登录）。
					</Text>
				)}
				<VStack align="stretch" gap={3}>
					{profiles.map((p) => (
						<Box key={p.id} borderWidth={1} rounded="xl" p={3}>
							<HStack justify="space-between" wrap="wrap">
								<VStack align="start" gap={0}>
									<HStack>
										<Text fontSize="sm">{p.label}</Text>
										<Badge>{p.mode}</Badge>
										{activeId === p.id && (
											<Badge colorPalette="green">使用中</Badge>
										)}
									</HStack>
									<Text fontSize="xs" color="fg.muted">
										{p.baseUrl || "（Sahayi 同源）"}
									</Text>
								</VStack>
								<HStack>
									{activeId !== p.id && (
										<Button size="xs" variant="outline" onClick={() => activate(p)}>
											切换到此连接
										</Button>
									)}
									<Button
										size="xs"
										variant="ghost"
										colorPalette="red"
										onClick={() => remove(p.id)}
									>
										删除
									</Button>
								</HStack>
							</HStack>
							{p.mode === "sub2api" && p.sub2api && (
								<HStack mt={2} wrap="wrap">
									<Text fontSize="xs" color="fg.muted">
										密钥
									</Text>
									<select
										value={p.sub2api.selectedKeyId ?? ""}
										onChange={(e) => selectKey(p, e.target.value)}
										style={{ padding: 6, borderRadius: 8 }}
									>
										{p.sub2api.keys.map((k) => (
											<option key={k.id} value={k.id}>
												{k.name}
												{k.key ? ` · ${k.key.slice(0, 10)}…` : ""}
											</option>
										))}
									</select>
									<Button
										size="xs"
										variant="ghost"
										onClick={() => refreshProviderModels(p)}
									>
										刷新模型
									</Button>
								</HStack>
							)}
							{p.mode === "local" && (
								<HStack mt={2}>
									<Code fontSize="xs">{p.apiKey ? `${p.apiKey.slice(0, 8)}…` : "未配置"}</Code>
									<Button size="xs" variant="ghost" onClick={() => refreshProviderModels(p)}>
										刷新模型
									</Button>
								</HStack>
							)}
							{p.mode === "sahayi" && (
								<HStack mt={2}>
									<Button size="xs" variant="outline" onClick={() => navigate("/signin")}>
										登录 / 切换账号
									</Button>
								</HStack>
							)}
						</Box>
					))}
				</VStack>
			</Box>
		</VStack>
	);
}
