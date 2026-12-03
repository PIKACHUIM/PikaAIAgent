/**
 * 首次部署初始化：创建第一个管理员账号
 *
 * 只有云端数据库还没有任何用户时才会展示；已初始化会自动回到登录页。
 */

import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
	Box,
	Button,
	Field,
	Heading,
	HStack,
	Input,
	Link as ChakraLink,
	Text,
	VStack,
} from "@chakra-ui/react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { authClient } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { getDisplayApiBase, setApiBase } from "~/lib/api";
import { toError } from "~/lib/http";
import { PasswordInput } from "~/components/ui/password-input";
import { toaster } from "~/components/ui/toaster";

const schema = z
	.object({
		email: z.string().min(1, { message: "邮箱不能为空" }),
		username: z.string().min(2, { message: "用户名至少 2 位" }).max(32, {
			message: "用户名最多 32 位",
		}),
		password: z.string().min(8, { message: "密码至少 8 位" }),
		confirm: z.string().min(1, { message: "请再次输入密码" }),
		token: z.string().optional(),
	})
	.refine((v) => v.password === v.confirm, {
		message: "两次输入的密码不一致",
		path: ["confirm"],
	});

export default function Setup() {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [serverUrl, setServerUrl] = useState(() => getDisplayApiBase());
	const token = useAuthStore((state) => state.token);

	const { data: status } = useQuery({
		queryKey: ["setup-status"],
		queryFn: () => authClient.setupStatus(),
		retry: false,
		staleTime: 0,
		refetchOnMount: "always",
	});

	useEffect(() => {
		// 已初始化时：有登录态直接进工作台（初始化成功即属此情形），否则回登录页
		if (!status?.initialized) return;
		navigate(token ? "/" : "/signin", { replace: true });
	}, [status, token, navigate]);

	const {
		register,
		handleSubmit,
		formState: { errors },
	} = useForm<z.infer<typeof schema>>({
		resolver: zodResolver(schema),
		defaultValues: { email: "", username: "", password: "", confirm: "", token: "" },
	});

	const mutation = useMutation({
		mutationFn: async (data: z.infer<typeof schema>) => {
			setApiBase(serverUrl);
			return authClient.setupAdmin({
				email: data.email,
				username: data.username,
				password: data.password,
				token: data.token?.trim() || undefined,
			});
		},
		onSuccess: () => {
			queryClient.setQueryData(["setup-status"], {
				initialized: true,
				app_name: status?.app_name ?? "Pika AI",
				setup_token_required: false,
			});
			toaster.success({ title: "初始化完成", description: "已创建管理员并登录" });
			navigate("/", { replace: true });
		},
		onError: (error: Error & { status?: number }) => {
			const message = toError(error, "请求未发出").message;
			if (error.status === 409) {
				queryClient.setQueryData(["setup-status"], {
					initialized: true,
					app_name: status?.app_name ?? "Pika AI",
					setup_token_required: false,
				});
				toaster.error({ title: "系统已初始化", description: "请直接登录" });
				navigate("/signin", { replace: true });
				return;
			}
			toaster.error({
				title: "初始化失败",
				description: `${message}（${getDisplayApiBase()}）`,
			});
		},
	});

	const onSubmit = (data: z.infer<typeof schema>) => {
		mutation.mutate(data);
	};

	return (
		<VStack p={4} h="dvh" justify="center" align="center" gap={2}>
			<Heading size="2xl" mb={1}>
				初始化 Pika AI
			</Heading>
			<Text color="fg.muted" mb={6} textAlign="center" maxW="md">
				这是首次部署，创建的管理员账号拥有全部后台权限。
			</Text>
			<Box w="full" maxW="md">
				<form onSubmit={handleSubmit(onSubmit)} style={{ width: "100%" }}>
					<VStack gap="4" align="stretch">
						<Field.Root>
							<Field.Label>服务器地址</Field.Label>
							<Input
								size="sm"
								value={serverUrl}
								placeholder="https://your-worker.workers.dev"
								onChange={(e) => setServerUrl(e.target.value)}
							/>
							<Field.HelperText>
								默认使用内置云端地址；本地开发可填 http://localhost:8787。
							</Field.HelperText>
						</Field.Root>
						{status?.setup_token_required && (
							<Field.Root invalid={!!errors.token}>
								<Field.Label>初始化令牌</Field.Label>
								<Input {...register("token")} />
								<Field.ErrorText>{errors.token?.message}</Field.ErrorText>
							</Field.Root>
						)}
						<Field.Root invalid={!!errors.email}>
							<Field.Label>邮箱</Field.Label>
							<Input
								placeholder="admin@example.com"
								{...register("email")}
							/>
							<Field.ErrorText>{errors.email?.message}</Field.ErrorText>
						</Field.Root>
						<Field.Root invalid={!!errors.username}>
							<Field.Label>用户名</Field.Label>
							<Input {...register("username")} />
							<Field.ErrorText>{errors.username?.message}</Field.ErrorText>
						</Field.Root>
						<Field.Root invalid={!!errors.password}>
							<Field.Label>密码</Field.Label>
							<PasswordInput {...register("password")} />
							<Field.ErrorText>{errors.password?.message}</Field.ErrorText>
						</Field.Root>
						<Field.Root invalid={!!errors.confirm}>
							<Field.Label>确认密码</Field.Label>
							<PasswordInput {...register("confirm")} />
							<Field.ErrorText>{errors.confirm?.message}</Field.ErrorText>
						</Field.Root>
						<Button type="submit" w="full" loading={mutation.isPending}>
							创建管理员并登录
						</Button>
						<HStack justify="center" fontSize="sm">
							<Text color="fg.muted">已完成初始化？</Text>
							<ChakraLink asChild>
								<Link to="/signin">去登录</Link>
							</ChakraLink>
						</HStack>
					</VStack>
				</form>
			</Box>
		</VStack>
	);
}
