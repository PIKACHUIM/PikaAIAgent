import { useState } from "react";
import {
	Badge,
	Box,
	Button,
	Code,
	Heading,
	HStack,
	Input,
	Spinner,
	Text,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";

type Section =
	| "overview"
	| "users"
	| "channels"
	| "models"
	| "groups"
	| "plans"
	| "redeem"
	| "settings";

const SECTIONS: Array<{ key: Section; label: string }> = [
	{ key: "overview", label: "概览" },
	{ key: "users", label: "用户" },
	{ key: "channels", label: "渠道" },
	{ key: "models", label: "模型" },
	{ key: "groups", label: "分组" },
	{ key: "plans", label: "套餐" },
	{ key: "redeem", label: "兑换码" },
	{ key: "settings", label: "设置" },
];

function micros(v: number): string {
	return `¥${(v / 1_000_000).toFixed(4)}`;
}

export default function Admin() {
	const user = useAuthStore((s) => s.user);
	const [section, setSection] = useState<Section>("overview");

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
	if (user.role !== "admin") {
		return (
			<VStack p={8}>
				<Text>需要管理员权限</Text>
				<Link to="/">
					<Button variant="ghost">返回</Button>
				</Link>
			</VStack>
		);
	}

	return (
		<VStack align="stretch" gap={4} p={{ base: 4, md: 8 }} maxW="6xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">管理后台</Heading>
				<Link to="/">
					<Button variant="ghost" size="sm">
						返回对话
					</Button>
				</Link>
			</HStack>
			<HStack gap={1} flexWrap="wrap">
				{SECTIONS.map((s) => (
					<Button
						key={s.key}
						size="sm"
						variant={section === s.key ? "solid" : "ghost"}
						onClick={() => setSection(s.key)}
					>
						{s.label}
					</Button>
				))}
			</HStack>
			{section === "overview" && <Overview />}
			{section === "users" && <Users />}
			{section === "channels" && <Channels />}
			{section === "models" && <Models />}
			{section === "groups" && <Groups />}
			{section === "plans" && <Plans />}
			{section === "redeem" && <RedeemCodes />}
			{section === "settings" && <SettingsPanel />}
		</VStack>
	);
}

function Panel({ children }: { children: React.ReactNode }) {
	return (
		<Box borderWidth={1} rounded="2xl" p={4}>
			{children}
		</Box>
	);
}

function useInvalidate(keys: string[]) {
	const qc = useQueryClient();
	return () => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

function Overview() {
	const { data, isLoading } = useQuery({ queryKey: ["admin-stats"], queryFn: api.admin.stats });
	if (isLoading || !data) return <Spinner />;
	return (
		<Panel>
			<VStack align="stretch" gap={3}>
				<HStack gap={6} flexWrap="wrap">
					<Text>用户 {data.counts.users}（管理员 {data.counts.admins}）</Text>
					<Text>模型 {data.counts.enabled_models}/{data.counts.models}</Text>
					<Text>
						渠道 {data.counts.active_channels}/{data.counts.channels}
					</Text>
					<Text>API Key {data.counts.api_keys}</Text>
					<Text>有效订阅 {data.counts.active_subscriptions}</Text>
				</HStack>
				<Text fontSize="sm" color="fg.muted">
					用户余额合计 {micros(data.total_balance_micros)} · 累计消耗{" "}
					{micros(data.usage.total_cost_micros)} · 累计请求 {data.usage.requests}
				</Text>
			</VStack>
		</Panel>
	);
}

function Users() {
	const { data, isLoading } = useQuery({
		queryKey: ["admin-users"],
		queryFn: () => api.admin.users(),
	});
	const invalidate = useInvalidate(["admin-users", "admin-stats"]);
	const patch = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.admin.patchUser(args.id, args.data),
		onSuccess: () => {
			invalidate();
			toaster.success({ title: "已更新" });
		},
		onError: (e: Error) => toaster.error({ title: "更新失败", description: e.message }),
	});
	const adjust = useMutation({
		mutationFn: (args: { id: string; amount: number }) =>
			api.admin.adjustBalance(args.id, args.amount, "管理员调整"),
		onSuccess: () => {
			invalidate();
			toaster.success({ title: "余额已调整" });
		},
	});

	if (isLoading || !data) return <Spinner />;
	return (
		<Panel>
			<VStack align="stretch" gap={2}>
				{data.users.map((u) => (
					<HStack key={u.id} justify="space-between" borderBottomWidth={1} py={2} wrap="wrap">
						<VStack align="start" gap={0}>
							<Text fontSize="sm">
								{u.username} · {u.email}
							</Text>
							<Text fontSize="xs" color="fg.muted">
								{u.role} · {u.status} · 余额 {micros(u.balance_micros)}
							</Text>
						</VStack>
						<HStack>
							<Button
								size="xs"
								variant="outline"
								onClick={() =>
									patch.mutate({
										id: u.id,
										data: { role: u.role === "admin" ? "user" : "admin" },
									})
								}
							>
								{u.role === "admin" ? "降为用户" : "升为管理员"}
							</Button>
							<Button
								size="xs"
								variant="outline"
								onClick={() =>
									patch.mutate({
										id: u.id,
										data: { status: u.status === "active" ? "suspended" : "active" },
									})
								}
							>
								{u.status === "active" ? "停用" : "启用"}
							</Button>
							<Button
								size="xs"
								variant="ghost"
								onClick={() => adjust.mutate({ id: u.id, amount: 1_000_000 })}
							>
								+¥1
							</Button>
						</HStack>
					</HStack>
				))}
			</VStack>
		</Panel>
	);
}

function Channels() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-channels"],
		queryFn: api.admin.channels,
	});
	const [form, setForm] = useState({
		name: "",
		type: "openai",
		base_url: "",
		api_key: "",
		models: "",
	});
	const create = useMutation({
		mutationFn: () =>
			api.admin.createChannel({
				name: form.name,
				type: form.type,
				base_url: form.base_url,
				api_key: form.api_key,
				supported_models: form.models
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean),
			}),
		onSuccess: () => {
			setForm({ name: "", type: "openai", base_url: "", api_key: "", models: "" });
			refetch();
			toaster.success({ title: "渠道已创建" });
		},
		onError: (e: Error) => toaster.error({ title: "创建失败", description: e.message }),
	});
	const test = useMutation({
		mutationFn: (id: string) => api.admin.testChannel(id),
		onSuccess: (res) => {
			refetch();
			toaster.success({
				title: res.ok ? "连接正常" : "连接失败",
				description: `${res.latency_ms}ms${res.error ? ` · ${res.error}` : ""}`,
			});
		},
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.admin.deleteChannel(id),
		onSuccess: () => refetch(),
	});

	return (
		<VStack align="stretch" gap={4}>
			<Panel>
				<Heading size="sm" mb={2}>
					新增渠道
				</Heading>
				<VStack align="stretch" gap={2}>
					<HStack>
						<Input
							size="sm"
							placeholder="名称"
							value={form.name}
							onChange={(e) => setForm({ ...form, name: e.target.value })}
						/>
						<Input
							size="sm"
							placeholder="类型：openai / minimax / xai"
							value={form.type}
							onChange={(e) => setForm({ ...form, type: e.target.value })}
						/>
					</HStack>
					<Input
						size="sm"
						placeholder="Base URL，例如 https://api.openai.com/v1"
						value={form.base_url}
						onChange={(e) => setForm({ ...form, base_url: e.target.value })}
					/>
					<Input
						size="sm"
						type="password"
						placeholder="上游 API Key"
						value={form.api_key}
						onChange={(e) => setForm({ ...form, api_key: e.target.value })}
					/>
					<Input
						size="sm"
						placeholder="支持的模型，逗号分隔"
						value={form.models}
						onChange={(e) => setForm({ ...form, models: e.target.value })}
					/>
					<Button size="sm" onClick={() => create.mutate()} disabled={!form.name || !form.base_url || !form.api_key}>
						创建
					</Button>
				</VStack>
			</Panel>
			<Panel>
				{isLoading || !data ? (
					<Spinner />
				) : (
					<VStack align="stretch" gap={2}>
						{data.channels.map((ch) => (
							<HStack key={ch.id} justify="space-between" borderBottomWidth={1} py={2} wrap="wrap">
								<VStack align="start" gap={0}>
									<Text fontSize="sm">
										{ch.name} <Badge>{ch.type}</Badge> {ch.status}
									</Text>
									<Text fontSize="xs" color="fg.muted">
										{ch.base_url} · {ch.supported_models}
									</Text>
								</VStack>
								<HStack>
									<Button size="xs" variant="outline" onClick={() => test.mutate(ch.id)}>
										测试
									</Button>
									<Button
										size="xs"
										variant="ghost"
										colorPalette="red"
										onClick={() => remove.mutate(ch.id)}
									>
										删除
									</Button>
								</HStack>
							</HStack>
						))}
					</VStack>
				)}
			</Panel>
		</VStack>
	);
}

function Models() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-models"],
		queryFn: api.admin.models,
	});
	const { data: channels } = useQuery({
		queryKey: ["admin-channels"],
		queryFn: api.admin.channels,
	});
	const [form, setForm] = useState({
		name: "",
		display_name: "",
		channel_id: "",
		input: "0",
		output: "0",
		per_request: "",
		chat: true,
		image: false,
		video: false,
	});
	const create = useMutation({
		mutationFn: () =>
			api.admin.createModel({
				name: form.name,
				display_name: form.display_name || form.name,
				channel_id: form.channel_id,
				capabilities: { chat: form.chat, image: form.image, video: form.video },
				input_price_per_m_tokens: Number(form.input) || 0,
				output_price_per_m_tokens: Number(form.output) || 0,
				per_request_price: form.per_request ? Number(form.per_request) : null,
			}),
		onSuccess: () => {
			refetch();
			toaster.success({ title: "模型已创建" });
		},
		onError: (e: Error) => toaster.error({ title: "创建失败", description: e.message }),
	});
	const toggle = useMutation({
		mutationFn: (args: { id: string; enabled: boolean }) =>
			api.admin.patchModel(args.id, { enabled: args.enabled }),
		onSuccess: () => refetch(),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.admin.deleteModel(id),
		onSuccess: () => refetch(),
	});

	return (
		<VStack align="stretch" gap={4}>
			<Panel>
				<Heading size="sm" mb={2}>
					新增模型
				</Heading>
				<VStack align="stretch" gap={2}>
					<HStack>
						<Input
							size="sm"
							placeholder="模型名，如 gpt-4o"
							value={form.name}
							onChange={(e) => setForm({ ...form, name: e.target.value })}
						/>
						<Input
							size="sm"
							placeholder="显示名"
							value={form.display_name}
							onChange={(e) => setForm({ ...form, display_name: e.target.value })}
						/>
					</HStack>
					<HStack>
						<select
							value={form.channel_id}
							onChange={(e) => setForm({ ...form, channel_id: e.target.value })}
							style={{ padding: 8, borderRadius: 8, flex: 1 }}
						>
							<option value="">选择渠道</option>
							{(channels?.channels ?? []).map((ch) => (
								<option key={ch.id} value={ch.id}>
									{ch.name}
								</option>
							))}
						</select>
						<Input
							size="sm"
							placeholder="输入价（微元/百万 token）"
							value={form.input}
							onChange={(e) => setForm({ ...form, input: e.target.value })}
						/>
						<Input
							size="sm"
							placeholder="输出价（微元/百万 token）"
							value={form.output}
							onChange={(e) => setForm({ ...form, output: e.target.value })}
						/>
						<Input
							size="sm"
							placeholder="按次价（微元，可空）"
							value={form.per_request}
							onChange={(e) => setForm({ ...form, per_request: e.target.value })}
						/>
					</HStack>
					<HStack>
						<Button
							size="xs"
							variant={form.chat ? "solid" : "outline"}
							onClick={() => setForm({ ...form, chat: !form.chat })}
						>
							对话
						</Button>
						<Button
							size="xs"
							variant={form.image ? "solid" : "outline"}
							onClick={() => setForm({ ...form, image: !form.image })}
						>
							生图
						</Button>
						<Button
							size="xs"
							variant={form.video ? "solid" : "outline"}
							onClick={() => setForm({ ...form, video: !form.video })}
						>
							视频
						</Button>
						<Button
							size="sm"
							ml="auto"
							onClick={() => create.mutate()}
							disabled={!form.name || !form.channel_id}
						>
							创建
						</Button>
					</HStack>
				</VStack>
			</Panel>
			<Panel>
				{isLoading || !data ? (
					<Spinner />
				) : (
					<VStack align="stretch" gap={2}>
						{data.models.map((m) => (
							<HStack key={m.id} justify="space-between" borderBottomWidth={1} py={2} wrap="wrap">
								<VStack align="start" gap={0}>
									<Text fontSize="sm">
										{m.name}{" "}
										<Badge colorPalette={m.enabled ? "green" : "gray"}>
											{m.enabled ? "启用" : "停用"}
										</Badge>
									</Text>
									<Text fontSize="xs" color="fg.muted">
										{m.capabilities} · 输入 {micros(m.input_price_per_m_tokens)}/M · 输出{" "}
										{micros(m.output_price_per_m_tokens)}/M
									</Text>
								</VStack>
								<HStack>
									<Button
										size="xs"
										variant="outline"
										onClick={() => toggle.mutate({ id: m.id, enabled: !m.enabled })}
									>
										{m.enabled ? "停用" : "启用"}
									</Button>
									<Button
										size="xs"
										variant="ghost"
										colorPalette="red"
										onClick={() => remove.mutate(m.id)}
									>
										删除
									</Button>
								</HStack>
							</HStack>
						))}
					</VStack>
				)}
			</Panel>
		</VStack>
	);
}

function Groups() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-groups"],
		queryFn: api.admin.groups,
	});
	const [name, setName] = useState("");
	const [rate, setRate] = useState("1");
	const create = useMutation({
		mutationFn: () =>
			api.admin.upsertGroup({ name, rate_multiplier: Number(rate) || 1 }),
		onSuccess: () => {
			setName("");
			refetch();
		},
	});
	if (isLoading || !data) return <Spinner />;
	return (
		<Panel>
			<HStack mb={3}>
				<Input size="sm" placeholder="分组名" value={name} onChange={(e) => setName(e.target.value)} />
				<Input size="sm" placeholder="倍率" value={rate} onChange={(e) => setRate(e.target.value)} />
				<Button size="sm" onClick={() => create.mutate()} disabled={!name}>
					新增
				</Button>
			</HStack>
			{data.groups.map((g) => (
				<HStack key={g.id} justify="space-between" borderBottomWidth={1} py={2}>
					<Text fontSize="sm">
						{g.name} · 倍率 {g.rate_multiplier}
					</Text>
					<Text fontSize="xs" color="fg.muted">
						{g.id}
					</Text>
				</HStack>
			))}
		</Panel>
	);
}

function Plans() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-plans"],
		queryFn: api.admin.plans,
	});
	const [form, setForm] = useState({ name: "", price: "0", days: "30", quota: "0" });
	const create = useMutation({
		mutationFn: () =>
			api.admin.createPlan({
				name: form.name,
				price_micros: Number(form.price) || 0,
				period_days: Number(form.days) || 30,
				included_quota_micros: Number(form.quota) || 0,
			}),
		onSuccess: () => {
			setForm({ name: "", price: "0", days: "30", quota: "0" });
			refetch();
		},
	});
	if (isLoading || !data) return <Spinner />;
	return (
		<Panel>
			<VStack align="stretch" gap={2}>
				<HStack>
					<Input size="sm" placeholder="套餐名" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
					<Input size="sm" placeholder="价格（微元）" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
					<Input size="sm" placeholder="天数" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
					<Input size="sm" placeholder="额度（微元）" value={form.quota} onChange={(e) => setForm({ ...form, quota: e.target.value })} />
					<Button size="sm" onClick={() => create.mutate()} disabled={!form.name}>
						新增
					</Button>
				</HStack>
				{data.plans.map((p) => (
					<HStack key={p.id} justify="space-between" borderBottomWidth={1} py={2}>
						<Text fontSize="sm">
							{p.name} · {micros(p.price_micros)} / {p.period_days} 天 · 额度{" "}
							{micros(p.included_quota_micros)}
						</Text>
					</HStack>
				))}
			</VStack>
		</Panel>
	);
}

function RedeemCodes() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-redeem"],
		queryFn: api.admin.redeemCodes,
	});
	const [form, setForm] = useState({ value: "1000000", count: "5", maxUses: "" });
	const create = useMutation({
		mutationFn: () =>
			api.admin.createRedeemCodes({
				code_type: "quota",
				value_micros: Number(form.value) || 0,
				count: Number(form.count) || 1,
				max_uses: form.maxUses ? Number(form.maxUses) : null,
			}),
		onSuccess: (res) => {
			refetch();
			toaster.success({ title: "已生成", description: res.codes.join(", ") });
		},
	});
	if (isLoading || !data) return <Spinner />;
	return (
		<Panel>
			<VStack align="stretch" gap={2}>
				<HStack>
					<Input size="sm" placeholder="额度（微元）" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
					<Input size="sm" placeholder="数量" value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} />
					<Input size="sm" placeholder="最大使用次数（可空）" value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: e.target.value })} />
					<Button size="sm" onClick={() => create.mutate()}>
						生成
					</Button>
				</HStack>
				{data.codes.map((c) => (
					<HStack key={c.id} justify="space-between" borderBottomWidth={1} py={1}>
						<Code fontSize="sm">{c.code}</Code>
						<Text fontSize="xs" color="fg.muted">
							{c.code_type} · 已用 {c.uses}
							{c.max_uses ? `/${c.max_uses}` : ""} · {c.status}
						</Text>
					</HStack>
				))}
			</VStack>
		</Panel>
	);
}

function SettingsPanel() {
	const { data, isLoading, refetch } = useQuery({
		queryKey: ["admin-settings"],
		queryFn: api.admin.settings,
	});
	const [draft, setDraft] = useState<Record<string, string>>({});
	const save = useMutation({
		mutationFn: () => api.admin.saveSettings({ ...(data?.settings ?? {}), ...draft }),
		onSuccess: () => {
			setDraft({});
			refetch();
			toaster.success({ title: "已保存" });
		},
	});
	if (isLoading || !data) return <Spinner />;
	const merged = { ...data.settings, ...draft };
	return (
		<Panel>
			<VStack align="stretch" gap={2}>
				{Object.entries(merged).map(([key, value]) => (
					<HStack key={key}>
						<Text w={56} fontSize="sm">
							{key}
						</Text>
						<Input
							size="sm"
							value={value}
							onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
						/>
					</HStack>
				))}
				<Button size="sm" alignSelf="start" onClick={() => save.mutate()}>
					保存
				</Button>
			</VStack>
		</Panel>
	);
}
