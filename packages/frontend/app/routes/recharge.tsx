import { useState } from "react";
import {
	Badge,
	Box,
	Button,
	Heading,
	HStack,
	Input,
	SimpleGrid,
	Text,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, redirect } from "react-router";
import { api } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";
import { useT } from "~/lib/i18n";

/** 免登录模式没有云端余额，充值页直接去连接设置 */
export function clientLoader() {
	if (useAuthStore.getState().guest) return redirect("/connect");
	return null;
}

function yuan(micros: number) {
	return `¥${(micros / 1_000_000).toFixed(2)}`;
}

function statusColor(status: string) {
	if (status === "paid") return "green";
	if (status === "failed") return "red";
	if (status === "expired") return "gray";
	return "orange";
}

export default function Recharge() {
	const user = useAuthStore((s) => s.user);
	const t = useT();
	const [redeemCode, setRedeemCode] = useState("");
	const qc = useQueryClient();
	const { data: config } = useQuery({
		queryKey: ["payment-config"],
		queryFn: api.payments.config,
	});
	const [provider, setProvider] = useState("manual");

	const redeem = useMutation({
		mutationFn: () => api.redeem(redeemCode.trim()),
		onSuccess: () => {
			toaster.success({ title: "兑换成功" });
			setRedeemCode("");
			qc.invalidateQueries();
		},
		onError: (err: Error) => toaster.error({ title: "兑换失败", description: err.message }),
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

	const availableProviders = [
		{ key: "manual", label: t("recharge.providerManual") },
		...(config?.providers.nowpayments ? [{ key: "nowpayments", label: t("recharge.providerCrypto") }] : []),
		...(config?.providers.zpay ? [{ key: "zpay", label: t("recharge.providerAlipay") }] : []),
	];

	return (
		<VStack align="stretch" gap={5} p={{ base: 4, md: 8 }} maxW="6xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">{t("recharge.title")}</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						{t("agents.back")}
					</Button>
				</Link>
			</HStack>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<HStack justify="space-between" flexWrap="wrap" gap={3}>
					<VStack align="start" gap={0}>
						<Text fontSize="sm" color="fg.muted">
							{t("recharge.balance")}
						</Text>
						<Text fontSize="3xl" fontWeight="bold">
							{yuan(user.balanceMicros)}
						</Text>
					</VStack>
					<VStack align="end" gap={1}>
						<Text fontSize="sm" color="fg.muted">
							{t("recharge.redeem")}
						</Text>
						<HStack>
							<Input
								size="sm"
								w="200px"
								placeholder={t("recharge.redeemPlaceholder")}
								value={redeemCode}
								onChange={(e) => setRedeemCode(e.target.value)}
							/>
							<Button
								size="sm"
								disabled={!redeemCode.trim() || redeem.isPending}
								onClick={() => redeem.mutate()}
							>
								{t("recharge.redeemAction")}
							</Button>
						</HStack>
					</VStack>
				</HStack>
			</Box>

			<PlanGrid provider={provider} />

			<Box borderWidth={1} rounded="2xl" p={4}>
				<HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}>
					<Text fontWeight="semibold">{t("recharge.custom")}</Text>
					<HStack gap={1}>
						{availableProviders.map((p) => (
							<Button
								key={p.key}
								size="xs"
								variant={provider === p.key ? "solid" : "ghost"}
								onClick={() => setProvider(p.key)}
							>
								{p.label}
							</Button>
						))}
					</HStack>
				</HStack>
				<CustomAmount provider={provider} />
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Text fontWeight="semibold" mb={3}>
				{t("recharge.orders")}
				</Text>
				<OrderList />
			</Box>

			{user.role === "admin" && <AdminOrders />}
		</VStack>
	);
}

function PlanGrid({ provider }: { provider: string }) {
	const qc = useQueryClient();
	const t = useT();
	const { data } = useQuery({ queryKey: ["payment-plans"], queryFn: api.payments.plans });
	const buy = useMutation({
		mutationFn: (planId: string) =>
			api.payments.createOrder({ plan_id: planId, provider }),
		onSuccess: (res) => {
			if (res.order.pay_url) {
				window.open(res.order.pay_url, "_blank", "noopener");
			} else {
				toaster.success({ title: "订单已创建", description: "请联系管理员确认到账" });
			}
			qc.invalidateQueries({ queryKey: ["payment-orders"] });
		},
		onError: (err: Error) => toaster.error({ title: "下单失败", description: err.message }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<Text fontWeight="semibold">{t("recharge.plans")}</Text>
			<SimpleGrid columns={{ base: 1, md: 3 }} gap={3}>
				{(data?.plans ?? []).map((plan) => (
					<Box key={plan.id} borderWidth={1} rounded="2xl" p={4}>
						<Text fontWeight="semibold">{plan.name}</Text>
						<Text fontSize="2xl" fontWeight="bold" my={1}>
							{yuan(plan.price_micros)}
						</Text>
						<Text fontSize="xs" color="fg.muted">
							{plan.period_days > 0 ? `${plan.period_days} ${t("common.days")}` : t("common.permanent")} ·{" "}
							{yuan(plan.included_quota_micros)}
						</Text>
						<Button
							mt={3}
							size="sm"
							w="full"
							colorPalette="blue"
							disabled={buy.isPending}
							onClick={() => buy.mutate(plan.id)}
						>
							{t("recharge.buy")}
						</Button>
					</Box>
				))}
			</SimpleGrid>
			{!data?.plans?.length && (
				<Text fontSize="sm" color="fg.muted">
					{t("recharge.noPlans")}
				</Text>
			)}
		</VStack>
	);
}

function CustomAmount({ provider }: { provider: string }) {
	const qc = useQueryClient();
	const t = useT();
	const [amount, setAmount] = useState("10");
	const create = useMutation({
		mutationFn: () =>
			api.payments.createOrder({
				amount_micros: Math.round(Number(amount) * 1_000_000),
				provider,
			}),
		onSuccess: (res) => {
			if (res.order.pay_url) {
				window.open(res.order.pay_url, "_blank", "noopener");
			} else {
				toaster.success({ title: "订单已创建", description: "请联系管理员确认到账" });
			}
			qc.invalidateQueries({ queryKey: ["payment-orders"] });
		},
		onError: (err: Error) => toaster.error({ title: "下单失败", description: err.message }),
	});
	const value = Number(amount);
	return (
		<HStack>
			<Input
				size="sm"
				type="number"
				min={1}
				w="160px"
				value={amount}
				onChange={(e) => setAmount(e.target.value)}
			/>
			<Text fontSize="sm">{t("common.yuan")}</Text>
			<Button
				size="sm"
				disabled={!Number.isFinite(value) || value <= 0 || create.isPending}
				onClick={() => create.mutate()}
			>
				{t("recharge.createOrder")}
			</Button>
		</HStack>
	);
}

function OrderList() {
	const t = useT();
	const { data } = useQuery({ queryKey: ["payment-orders"], queryFn: api.payments.orders });
	return (
		<VStack align="stretch" gap={2}>
			{(data?.orders ?? []).map((o) => (
				<HStack key={o.id} justify="space-between" borderBottomWidth={1} py={2} flexWrap="wrap">
					<HStack gap={2}>
						<Badge colorPalette={statusColor(o.status)}>{o.status}</Badge>
						<Text fontSize="sm">{yuan(o.amount_micros)}</Text>
						<Text fontSize="xs" color="fg.muted">
							{o.provider} · {o.created_at.slice(0, 19).replace("T", " ")}
						</Text>
					</HStack>
					{o.pay_url && o.status === "pending" && (
						<Button
							size="xs"
							variant="outline"
							onClick={() => window.open(o.pay_url!, "_blank", "noopener")}
						>
							{t("recharge.pay")}
						</Button>
					)}
				</HStack>
			))}
			{!data?.orders?.length && (
				<Text fontSize="sm" color="fg.muted">
					{t("recharge.noOrders")}
				</Text>
			)}
		</VStack>
	);
}

function AdminOrders() {
	const qc = useQueryClient();
	const t = useT();
	const { data } = useQuery({
		queryKey: ["admin-payment-orders"],
		queryFn: api.payments.adminOrders,
	});
	const markPaid = useMutation({
		mutationFn: (id: string) => api.payments.markPaid(id),
		onSuccess: () => {
			toaster.success({ title: "已确认到账" });
			qc.invalidateQueries();
		},
		onError: (err: Error) => toaster.error({ title: "操作失败", description: err.message }),
	});
	return (
		<Box borderWidth={1} rounded="2xl" p={4}>
			<Text fontWeight="semibold" mb={3}>
				{t("recharge.adminOrders")}
			</Text>
			<VStack align="stretch" gap={2}>
				{(data?.orders ?? []).map((o) => (
					<HStack key={o.id} justify="space-between" borderBottomWidth={1} py={2} flexWrap="wrap">
						<HStack gap={2}>
							<Badge colorPalette={statusColor(o.status)}>{o.status}</Badge>
							<Text fontSize="sm">{yuan(o.amount_micros)}</Text>
							<Text fontSize="xs" color="fg.muted">
								{o.provider} · {o.user_id}
							</Text>
						</HStack>
						{o.status === "pending" && (
							<Button
								size="xs"
								colorPalette="green"
								disabled={markPaid.isPending}
								onClick={() => markPaid.mutate(o.id)}
							>
								{t("recharge.confirmPaid")}
							</Button>
						)}
					</HStack>
				))}
				{!data?.orders?.length && (
					<Text fontSize="sm" color="fg.muted">
						{t("recharge.noOrders")}
					</Text>
				)}
			</VStack>
		</Box>
	);
}
