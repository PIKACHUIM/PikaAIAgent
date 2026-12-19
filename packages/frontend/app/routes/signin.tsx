import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
	Stack,
	HStack,
	Heading,
	VStack,
	Field,
	Input,
	Button,
	Link as ChakraLink,
	AbsoluteCenter,
	Spinner,
	Text,
	Box,
	Tabs,
	QrCode,
	Icon,
} from "@chakra-ui/react";
import { platform } from "@tauri-apps/plugin-os";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authClient, refreshProviderModels } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { newProfileId, useConnectionStore, type ConnectionProfile } from "~/stores/connection";
import { sub2apiListKeys, sub2apiLogin } from "~/lib/provider";
import { toaster } from "~/components/ui/toaster";
import { PasswordInput } from "~/components/ui/password-input";
import bgImg from "~/assets/login-bg.png";
import { LuCloud, LuExternalLink, LuKeyRound, LuMail, LuQrCode, LuServer } from "react-icons/lu";
import { QrCodeLoginStatus } from "~/enums";
import { useEffect, useState } from "react";
import { getDisplayApiBase, setApiBase } from "~/lib/api";
import { toError } from "~/lib/http";
import { openExternal } from "~/lib/local-agent";

type LoginMode = "sahayi" | "local" | "sub2api";

const MODES: Array<{ key: LoginMode; label: string; icon: typeof LuCloud }> = [
	{ key: "sahayi", label: "Sahayi 云端", icon: LuCloud },
	{ key: "local", label: "本地 API", icon: LuServer },
	{ key: "sub2api", label: "sub2api", icon: LuKeyRound },
];

/** 统一接口地址：去掉末尾斜杠与多余的 /v1（后续会自动拼接 /v1/...） */
function normalizeBaseUrl(raw: string): string {
	return raw
		.trim()
		.replace(/\/+$/, "")
		.replace(/\/v1$/i, "")
		.replace(/\/+$/, "");
}

export default function SignIn() {
	const navigate = useNavigate();
	const [searchParams] = useSearchParams();
	const rawNext = searchParams.get("next") ?? "/";
	const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";

	const schema = z.object({
		email: z.string().min(1, { message: "邮箱不能为空" }),
		password: z.string().min(1, { message: "密码不能为空" }),
	});

	const {
		register,
		handleSubmit,
		formState: { errors },
	} = useForm<z.infer<typeof schema>>({
		resolver: zodResolver(schema),
		defaultValues: {
			email: "",
			password: "",
		},
	});

	const defaultTab = (() => {
		try {
			const p = platform();
			return p === "android" || p === "ios" ? "email_password" : "qr_code";
		} catch (error) {
			return "email_password";
		}
	})();

	const [mode, setMode] = useState<LoginMode>("sahayi");
	const [busy, setBusy] = useState(false);

	/** 服务器地址：默认取当前站点/编译期地址，可改成任意 Sahayi 云端 */
	const [serverUrl, setServerUrl] = useState(() => getDisplayApiBase());
	const queryClient = useQueryClient();

	function applyServerUrl() {
		setApiBase(serverUrl);
		setServerUrl(getDisplayApiBase());
		queryClient.invalidateQueries({ queryKey: ["setup-status"] });
		queryClient.invalidateQueries({ queryKey: ["qrcode"] });
	}

	const onSubmit = (data: z.infer<typeof schema>) => {
		applyServerUrl();
		mutation.mutate(data);
	};

	const { data: setupStatus } = useQuery({
		queryKey: ["setup-status"],
		queryFn: () => authClient.setupStatus(),
		retry: false,
		staleTime: 0,
		refetchOnMount: "always",
	});

	// 空库时直接进入初始化页，不再要求用户点“初始化管理员”链接
	useEffect(() => {
		if (setupStatus && !setupStatus.initialized) {
			navigate("/setup", { replace: true });
		}
	}, [setupStatus, navigate]);

	const { data: qrCodeData, isLoading: isQrCodeLoading } = useQuery({
		queryKey: ["qrcode"],
		queryFn: async () => {
			return await authClient.getLoginQrCode({});
		},
	});

	const { data: qrCodeStatus } = useQuery({
		queryKey: ["check-qrcode-status"],
		queryFn: async () => {
			return await authClient.checkQrCodeLoginStatus({
				qrCodeId: qrCodeData?.qrCodeId,
			});
		},
		enabled: !!qrCodeData?.qrCodeId,
		refetchInterval: 1000,
	});

	useEffect(() => {
		if (qrCodeStatus?.status === QrCodeLoginStatus.SCANNED) {
			toaster.success({
				title: "扫码成功",
				description: "请在手机上确认登录",
			});
		}
		if (qrCodeStatus?.status === QrCodeLoginStatus.CONFIRMED) {
			if (
				!qrCodeStatus.accessToken ||
				!qrCodeStatus.refreshToken ||
				!qrCodeStatus.user
			) {
				throw new Error("accessToken or refreshToken or user not defined");
			}
			toaster.success({
				title: "登录成功",
			});
			useAuthStore
				.getState()
				.signIn(
					qrCodeStatus.accessToken,
					qrCodeStatus.refreshToken,
					qrCodeStatus.user,
				);
			navigate(next, {
				viewTransition: true,
			});
		}
	}, [qrCodeStatus, navigate, next]);

	const mutation = useMutation({
		mutationFn: async (data: z.infer<typeof schema>) => {
			const res = await authClient.signInWithEmailPassword({
				email: data.email,
				password: data.password,
			});
			const user = res.user;
			if (!user) {
				throw new Error("user not defined");
			}
			return {
				accessToken: res.accessToken,
				refreshToken: res.refreshToken,
				user,
			};
		},
		onSuccess: (data) => {
			toaster.success({
				title: "登录成功",
			});
			useAuthStore
				.getState()
				.signIn(data.accessToken, data.refreshToken, data.user);
			navigate(next, {
				viewTransition: true,
			});
		},
		onError: (error) => {
			toaster.error({
				title: "登录失败",
				description: `${toError(error, "请求未发出").message}（${getDisplayApiBase()}）`,
			});
		},
	});

	/* ------------------------- 免登录：本地 API ------------------------- */

	const [localBaseUrl, setLocalBaseUrl] = useState("");
	const [localApiKey, setLocalApiKey] = useState("");
	const [localLabel, setLocalLabel] = useState("");

	async function enterLocalMode() {
		const baseUrl = normalizeBaseUrl(localBaseUrl);
		const apiKey = localApiKey.trim();
		if (!baseUrl) {
			toaster.error({ title: "请填写接口地址", description: "例如 https://api.openai.com" });
			return;
		}
		if (!apiKey) {
			toaster.error({ title: "请填写 API Key" });
			return;
		}
		setBusy(true);
		try {
			const profile: ConnectionProfile = {
				id: newProfileId(),
				mode: "local",
				label: localLabel.trim() || "本地 API",
				baseUrl,
				apiKey,
				createdAt: new Date().toISOString(),
			};
			const store = useConnectionStore.getState();
			store.upsert(profile);
			store.setActive(profile.id);
			await activateProfile(profile);
			useAuthStore.getState().signInGuest("local");
			toaster.success({ title: "已进入本地模式", description: profile.label });
			navigate(next, { viewTransition: true });
		} finally {
			setBusy(false);
		}
	}

	/* -------------------------- 免登录：sub2api -------------------------- */

	const [subBaseUrl, setSubBaseUrl] = useState("");
	const [subEmail, setSubEmail] = useState("");
	const [subPassword, setSubPassword] = useState("");

	async function enterSub2ApiMode() {
		const baseUrl = normalizeBaseUrl(subBaseUrl);
		if (!baseUrl || !subEmail.trim() || !subPassword) {
			toaster.error({
				title: "请填写完整",
				description: "需要服务地址、邮箱与密码",
			});
			return;
		}
		setBusy(true);
		try {
			const session = await sub2apiLogin({
				baseUrl,
				email: subEmail.trim(),
				password: subPassword,
			});
			const keys = await sub2apiListKeys({
				baseUrl,
				accessToken: session.accessToken,
			});
			if (keys.length === 0) throw new Error("该账号下没有可用密钥");
			const profile: ConnectionProfile = {
				id: newProfileId(),
				mode: "sub2api",
				label: `sub2api · ${subEmail.trim()}`,
				baseUrl,
				sub2api: {
					accessToken: session.accessToken,
					refreshToken: session.refreshToken,
					email: subEmail.trim(),
					keys,
					selectedKeyId: keys[0].id,
				},
				createdAt: new Date().toISOString(),
			};
			const store = useConnectionStore.getState();
			store.upsert(profile);
			store.setActive(profile.id);
			await activateProfile(profile);
			useAuthStore.getState().signInGuest("sub2api");
			toaster.success({ title: "已登录 sub2api", description: subEmail.trim() });
			navigate(next, { viewTransition: true });
		} catch (error) {
			toaster.error({
				title: "sub2api 登录失败",
				description: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}

	/** 拉取模型；失败只提示，不阻塞进入（可稍后在连接设置里修正） */
	async function activateProfile(profile: ConnectionProfile) {
		try {
			await refreshProviderModels(profile);
		} catch (error) {
			toaster.error({
				title: "未能拉取模型",
				description: `${error instanceof Error ? error.message : String(error)}，可稍后在「设置 → 连接设置」中修正`,
			});
		}
	}

	return (
		<HStack h="dvh">
			<Stack
				display={{ base: "none", lg: "flex" }}
				w="full"
				h="full"
				position="relative"
				style={{
					backgroundImage: `url(${bgImg})`,
					backgroundSize: "cover",
				}}
			>
				<Box
					position="absolute"
					bottom="10%"
					left="10%"
					color="white"
					maxW="440px"
					textShadow="0 2px 6px rgba(0,0,0,0.45)"
				>
					<Heading size="2xl" mb={3}>
						Sahayi
					</Heading>
					<Text fontSize="xl" fontWeight="medium" mb={2}>
						可自托管的 AI 工作台
					</Text>
					<Text fontSize="md" mb={1}>
						对话、生成、Agent 与计费一体化。
					</Text>
					<Text fontSize="md" opacity={0.85}>
						可接入任意 OpenAI 兼容模型，也可部署在自己的服务器上。
					</Text>
				</Box>
			</Stack>
			<VStack
				p={4}
				w="full"
				h="full"
				maxW="4xl"
				mx="auto"
				justify="center"
				align="center"
			>
				<Heading size="2xl" mb={2}>
					欢迎回来
				</Heading>
				<Text color="gray.600" mb={6}>
					登录 Sahayi 云端，或直接使用自己的模型接口。
				</Text>

				<HStack w="full" maxW="md" gap={2} mb={4}>
					{MODES.map((m) => (
						<Button
							key={m.key}
							flex={1}
							size="sm"
							variant={mode === m.key ? "solid" : "outline"}
							onClick={() => setMode(m.key)}
						>
							<Icon as={m.icon} />
							{m.label}
						</Button>
					))}
				</HStack>

				{mode === "sahayi" && (
					<Box w="full" maxW="md" mb={4}>
						<Field.Root>
							<Field.Label>服务器地址</Field.Label>
							<Input
								size="sm"
								value={serverUrl}
								placeholder="https://your-worker.workers.dev"
								onChange={(e) => setServerUrl(e.target.value)}
								onBlur={applyServerUrl}
							/>
							<Field.HelperText>
								默认使用当前站点；桌面端默认内置云端。可改为任意 Sahayi 云端（失焦生效）。
							</Field.HelperText>
						</Field.Root>
					</Box>
				)}

				{mode === "sahayi" && (
					<Tabs.Root
						defaultValue={defaultTab}
						variant="enclosed"
						w="full"
						maxW="md"
					>
						<Tabs.List w="full">
							<Tabs.Trigger w="full" value="email_password">
								<LuMail />
								邮箱登录
							</Tabs.Trigger>
							<Tabs.Trigger w="full" value="qr_code">
								<LuQrCode />
								扫码登录
							</Tabs.Trigger>
						</Tabs.List>
						<Tabs.Content value="email_password">
							<Stack gap="4" p={2} asChild align="flex-start" maxW="md" mx="auto">
								<form
									method="post"
									onSubmit={handleSubmit(onSubmit)}
									style={{
										width: "100%",
									}}
								>
									<Field.Root invalid={!!errors.email}>
										<Field.Label>邮箱</Field.Label>
										<Input {...register("email")} />
										<Field.ErrorText>{errors.email?.message}</Field.ErrorText>
									</Field.Root>
									<Field.Root invalid={!!errors.password}>
										<Field.Label>密码</Field.Label>
										<PasswordInput {...register("password")} />
										<Field.ErrorText>{errors.password?.message}</Field.ErrorText>
									</Field.Root>
									<Button type="submit" w="full" loading={mutation.isPending}>
										登录
									</Button>
									<HStack
										fontSize="sm"
										fontWeight="medium"
										justify="space-between"
										w="full"
									>
										<ChakraLink asChild>
											<Link to="/signup" viewTransition>
												没有账号? 注册
											</Link>
										</ChakraLink>
										<ChakraLink asChild>
											<Link to="/reset-password" viewTransition>
												忘记密码?
											</Link>
										</ChakraLink>
									</HStack>
								</form>
							</Stack>
						</Tabs.Content>
						<Tabs.Content value="qr_code">
							<Stack gap="3" p={2} align="center" maxW="md" mx="auto">
								<Box
									w="fit"
									h="fit"
									borderWidth={2}
									borderColor="border,info"
									borderRadius="2xl"
									p={2}
								>
									<QrCode.Root
										mx="auto"
										value={qrCodeData?.qrUrl || "loading..."}
										size="xl"
									>
										<QrCode.Frame>
											<QrCode.Pattern />
										</QrCode.Frame>
										<AbsoluteCenter
											bg="bg/80"
											boxSize="100%"
											hidden={!isQrCodeLoading}
										>
											<Spinner color="red" />
										</AbsoluteCenter>
									</QrCode.Root>
								</Box>
								<Text fontSize="sm" color="fg.muted" textAlign="center">
									用手机扫码，在浏览器中确认登录后，本设备会自动进入。
								</Text>
								<Button
									size="sm"
									variant="outline"
									disabled={!qrCodeData?.qrUrl}
									onClick={() => {
										if (qrCodeData?.qrUrl) openExternal(qrCodeData.qrUrl);
									}}
								>
									<LuExternalLink />
									在浏览器打开
								</Button>
							</Stack>
						</Tabs.Content>
					</Tabs.Root>
				)}

				{mode === "local" && (
					<VStack w="full" maxW="md" gap="4" align="stretch">
						<Field.Root>
							<Field.Label>接口地址</Field.Label>
							<Input
								placeholder="https://api.openai.com"
								value={localBaseUrl}
								onChange={(e) => setLocalBaseUrl(e.target.value)}
							/>
							<Field.HelperText>
								任意 OpenAI 兼容接口，不需要登录 Sahayi 云端。
							</Field.HelperText>
						</Field.Root>
						<Field.Root>
							<Field.Label>API Key</Field.Label>
							<PasswordInput
								placeholder="sk-..."
								value={localApiKey}
								onChange={(e) => setLocalApiKey(e.target.value)}
							/>
						</Field.Root>
						<Field.Root>
							<Field.Label>备注名称（可选）</Field.Label>
							<Input
								placeholder="例如：公司网关"
								value={localLabel}
								onChange={(e) => setLocalLabel(e.target.value)}
							/>
						</Field.Root>
						<Button w="full" loading={busy} onClick={enterLocalMode}>
							进入本地模式
						</Button>
					</VStack>
				)}

				{mode === "sub2api" && (
					<VStack w="full" maxW="md" gap="4" align="stretch">
						<Field.Root>
							<Field.Label>服务地址</Field.Label>
							<Input
								placeholder="https://sub2api.example.com"
								value={subBaseUrl}
								onChange={(e) => setSubBaseUrl(e.target.value)}
							/>
						</Field.Root>
						<Field.Root>
							<Field.Label>邮箱</Field.Label>
							<Input
								placeholder="you@example.com"
								value={subEmail}
								onChange={(e) => setSubEmail(e.target.value)}
							/>
						</Field.Root>
						<Field.Root>
							<Field.Label>密码</Field.Label>
							<PasswordInput
								value={subPassword}
								onChange={(e) => setSubPassword(e.target.value)}
							/>
						</Field.Root>
						<Button w="full" loading={busy} onClick={enterSub2ApiMode}>
							登录 sub2api
						</Button>
						<Text fontSize="xs" color="fg.muted" textAlign="center">
							使用 sub2api 账号中的密钥直连，不经过 Sahayi 云端。
						</Text>
					</VStack>
				)}
			</VStack>
		</HStack>
	);
}
