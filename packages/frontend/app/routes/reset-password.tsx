import { useState } from "react";
import {
	Stack,
	HStack,
	Heading,
	VStack,
	Field,
	Input,
	Button,
	Link as ChakraLink,
	Text,
} from "@chakra-ui/react";
import { Link, useNavigate } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { api } from "~/client";
import { toaster } from "~/components/ui/toaster";
import bgImg from "~/assets/reset-password-bg.png";

export default function ResetPassword() {
	const navigate = useNavigate();
	const [step, setStep] = useState<"email" | "code">("email");
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [password, setPassword] = useState("");

	const sendCode = useMutation({
		mutationFn: () => api.sendCode({ email: email.trim(), type: "reset" }),
		onSuccess: () => {
			setStep("code");
			toaster.success({
				title: "验证码已发送",
				description: "请检查邮箱并在 10 分钟内完成重置",
			});
		},
		onError: (error: Error) => {
			toaster.error({ title: "发送失败", description: error.message });
		},
	});

	const reset = useMutation({
		mutationFn: () =>
			api.resetPassword({ email: email.trim(), code: code.trim(), password }),
		onSuccess: () => {
			toaster.success({ title: "密码已重置", description: "请使用新密码登录" });
			navigate("/signin");
		},
		onError: (error: Error) => {
			toaster.error({ title: "重置失败", description: error.message });
		},
	});

	return (
		<HStack h="dvh">
			<VStack
				p={4}
				w="full"
				h="full"
				maxW="4xl"
				mx="auto"
				justify="center"
				align="center"
			>
				<Stack gap="4" p={2} align="flex-start" maxW="md" mx="auto" w="full">
					<Heading size="2xl">重置密码</Heading>
					{step === "email" ? (
						<>
							<Text color="fg.muted">
								输入注册邮箱，我们会发送 6 位验证码。
							</Text>
							<Field.Root>
								<Field.Label>邮箱</Field.Label>
								<Input
									type="email"
									value={email}
									onChange={(e) => setEmail(e.target.value)}
								/>
							</Field.Root>
							<Button
								w="full"
								loading={sendCode.isPending}
								disabled={!email.trim()}
								onClick={() => sendCode.mutate()}
							>
								发送验证码
							</Button>
						</>
					) : (
						<>
							<Text color="fg.muted">验证码已发送至 {email}</Text>
							<Field.Root>
								<Field.Label>验证码</Field.Label>
								<Input
									value={code}
									onChange={(e) => setCode(e.target.value)}
									maxLength={6}
								/>
							</Field.Root>
							<Field.Root>
								<Field.Label>新密码</Field.Label>
								<Input
									type="password"
									value={password}
									onChange={(e) => setPassword(e.target.value)}
								/>
								<Field.HelperText>至少 8 位</Field.HelperText>
							</Field.Root>
							<Button
								w="full"
								loading={reset.isPending}
								disabled={!code.trim() || password.length < 8}
								onClick={() => reset.mutate()}
							>
								重置密码
							</Button>
							<Button
								w="full"
								variant="ghost"
								onClick={() => setStep("email")}
							>
								重新输入邮箱
							</Button>
						</>
					)}
					<HStack fontSize="sm" fontWeight="medium" justify="center" w="full">
						<ChakraLink asChild>
							<Link to="/signin" viewTransition>
								返回登录
							</Link>
						</ChakraLink>
					</HStack>
				</Stack>
			</VStack>
			<Stack
				display={{ base: "none", lg: "flex" }}
				w="full"
				h="full"
				style={{
					backgroundImage: `url(${bgImg})`,
					backgroundSize: "cover",
				}}
			/>
		</HStack>
	);
}
