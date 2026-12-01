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
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";

type Tab = "skills" | "rules" | "mcp" | "hub";

const TABS: Array<{ key: Tab; label: string }> = [
	{ key: "skills", label: "技能" },
	{ key: "rules", label: "规则" },
	{ key: "mcp", label: "MCP" },
	{ key: "hub", label: "SkillHub" },
];

export default function SkillsPage() {
	const [tab, setTab] = useState<Tab>("skills");
	const user = useAuthStore((s) => s.user);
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
		<VStack align="stretch" gap={5} p={{ base: 4, md: 8 }} maxW="5xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">技能与扩展</Heading>
				<Link to="/settings">
					<Button size="sm" variant="ghost">
						返回设置
					</Button>
				</Link>
			</HStack>
			<HStack gap={1} flexWrap="wrap">
				{TABS.map((t) => (
					<Button
						key={t.key}
						size="sm"
						variant={tab === t.key ? "solid" : "ghost"}
						onClick={() => setTab(t.key)}
					>
						{t.label}
					</Button>
				))}
			</HStack>
			{tab === "skills" && <SkillsPanel />}
			{tab === "rules" && <RulesPanel />}
			{tab === "mcp" && <McpPanel />}
			{tab === "hub" && <HubPanel />}
		</VStack>
	);
}

function SkillsPanel() {
	const qc = useQueryClient();
	const isAdmin = useAuthStore((s) => s.user?.role === "admin");
	const { data } = useQuery({ queryKey: ["skills"], queryFn: api.skills.list });
	const [form, setForm] = useState({ name: "", description: "", content: "", global: false });
	const create = useMutation({
		mutationFn: () => api.skills.create(form),
		onSuccess: () => {
			setForm({ name: "", description: "", content: "", global: false });
			qc.invalidateQueries({ queryKey: ["skills"] });
			toaster.success({ title: "技能已保存" });
		},
		onError: (e: Error) => toaster.error({ title: "保存失败", description: e.message }),
	});
	const update = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.skills.update(args.id, args.data),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["skills"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.skills.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["skills"] }),
	});

	return (
		<VStack align="stretch" gap={4}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					新建技能（SKILL.md）
				</Heading>
				<VStack align="stretch" gap={2}>
					<Input
						size="sm"
						placeholder="技能名称"
						value={form.name}
						onChange={(e) => setForm({ ...form, name: e.target.value })}
					/>
					<Input
						size="sm"
						placeholder="一句话描述（对话中按需引用）"
						value={form.description}
						onChange={(e) => setForm({ ...form, description: e.target.value })}
					/>
					<Textarea
						size="sm"
						rows={6}
						placeholder="技能正文 / 步骤"
						value={form.content}
						onChange={(e) => setForm({ ...form, content: e.target.value })}
					/>
					{isAdmin && (
						<Button
							size="xs"
							variant={form.global ? "solid" : "outline"}
							alignSelf="start"
							onClick={() => setForm({ ...form, global: !form.global })}
						>
							全局共享
						</Button>
					)}
					<Button
						size="sm"
						alignSelf="start"
						disabled={!form.name || !form.content}
						onClick={() => create.mutate()}
					>
						保存
					</Button>
				</VStack>
			</Box>
			{(data?.skills ?? []).map((s) => (
				<Box key={s.id} borderWidth={1} rounded="xl" p={3}>
					<HStack justify="space-between">
						<HStack>
							<Text fontSize="sm">{s.name}</Text>
							{s.owner_id === null && <Badge>全局</Badge>}
							<Badge colorPalette={s.enabled ? "green" : "gray"}>
								{s.enabled ? "启用" : "停用"}
							</Badge>
							{s.source === "skillhub" && <Badge colorPalette="purple">Hub</Badge>}
						</HStack>
						<HStack>
							<Button
								size="xs"
								variant="outline"
								onClick={() => update.mutate({ id: s.id, data: { enabled: !s.enabled } })}
							>
								{s.enabled ? "停用" : "启用"}
							</Button>
							<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(s.id)}>
								删除
							</Button>
						</HStack>
					</HStack>
					<Text fontSize="xs" color="fg.muted" mt={1}>
						{s.description || s.content.slice(0, 100)}
					</Text>
				</Box>
			))}
		</VStack>
	);
}

function RulesPanel() {
	const qc = useQueryClient();
	const isAdmin = useAuthStore((s) => s.user?.role === "admin");
	const { data } = useQuery({ queryKey: ["rules"], queryFn: api.rules.list });
	const [form, setForm] = useState({ name: "", content: "", global: false });
	const create = useMutation({
		mutationFn: () => api.rules.create(form),
		onSuccess: () => {
			setForm({ name: "", content: "", global: false });
			qc.invalidateQueries({ queryKey: ["rules"] });
		},
		onError: (e: Error) => toaster.error({ title: "保存失败", description: e.message }),
	});
	const update = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.rules.update(args.id, args.data),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["rules"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.rules.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["rules"] }),
	});
	return (
		<VStack align="stretch" gap={4}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					新建规则（会注入每次对话的系统提示）
				</Heading>
				<VStack align="stretch" gap={2}>
					<Input
						size="sm"
						placeholder="规则名称"
						value={form.name}
						onChange={(e) => setForm({ ...form, name: e.target.value })}
					/>
					<Textarea
						size="sm"
						rows={4}
						placeholder="例如：回答保持简洁，代码使用 TypeScript"
						value={form.content}
						onChange={(e) => setForm({ ...form, content: e.target.value })}
					/>
					{isAdmin && (
						<Button
							size="xs"
							variant={form.global ? "solid" : "outline"}
							alignSelf="start"
							onClick={() => setForm({ ...form, global: !form.global })}
						>
							全局共享
						</Button>
					)}
					<Button
						size="sm"
						alignSelf="start"
						disabled={!form.name || !form.content}
						onClick={() => create.mutate()}
					>
						保存
					</Button>
				</VStack>
			</Box>
			{(data?.rules ?? []).map((r) => (
				<HStack key={r.id} borderWidth={1} rounded="xl" p={3} justify="space-between">
					<VStack align="start" gap={0}>
						<HStack>
							<Text fontSize="sm">{r.name}</Text>
							{r.owner_id === null && <Badge>全局</Badge>}
							<Badge colorPalette={r.enabled ? "green" : "gray"}>
								{r.enabled ? "启用" : "停用"}
							</Badge>
						</HStack>
						<Text fontSize="xs" color="fg.muted">
							{r.content.slice(0, 120)}
						</Text>
					</VStack>
					<HStack>
						<Button
							size="xs"
							variant="outline"
							onClick={() => update.mutate({ id: r.id, data: { enabled: !r.enabled } })}
						>
							{r.enabled ? "停用" : "启用"}
						</Button>
						<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(r.id)}>
							删除
						</Button>
					</HStack>
				</HStack>
			))}
		</VStack>
	);
}

function McpPanel() {
	const qc = useQueryClient();
	const isAdmin = useAuthStore((s) => s.user?.role === "admin");
	const { data } = useQuery({ queryKey: ["mcp"], queryFn: api.mcp.list });
	const [form, setForm] = useState({ name: "", url: "", global: false });
	const [tools, setTools] = useState<Record<string, string[]>>({});
	const create = useMutation({
		mutationFn: () => api.mcp.create({ ...form, transport: "streamable-http" }),
		onSuccess: () => {
			setForm({ name: "", url: "", global: false });
			qc.invalidateQueries({ queryKey: ["mcp"] });
		},
		onError: (e: Error) => toaster.error({ title: "保存失败", description: e.message }),
	});
	const test = useMutation({
		mutationFn: (id: string) => api.mcp.tools(id),
		onSuccess: (res, id) => {
			setTools({ ...tools, [id]: res.tools.map((t) => t.name) });
			qc.invalidateQueries({ queryKey: ["mcp"] });
			toaster.success({
				title: res.status === "ok" ? "连接成功" : "连接失败",
				description: res.error,
			});
		},
	});
	const update = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.mcp.update(args.id, args.data),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["mcp"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.mcp.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["mcp"] }),
	});
	return (
		<VStack align="stretch" gap={4}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={2}>
					添加 MCP 服务（Streamable HTTP）
				</Heading>
				<VStack align="stretch" gap={2}>
					<Input
						size="sm"
						placeholder="名称"
						value={form.name}
						onChange={(e) => setForm({ ...form, name: e.target.value })}
					/>
					<Input
						size="sm"
						placeholder="MCP 端点，例如 https://example.com/mcp"
						value={form.url}
						onChange={(e) => setForm({ ...form, url: e.target.value })}
					/>
					{isAdmin && (
						<Button
							size="xs"
							variant={form.global ? "solid" : "outline"}
							alignSelf="start"
							onClick={() => setForm({ ...form, global: !form.global })}
						>
							全局共享
						</Button>
					)}
					<Button
						size="sm"
						alignSelf="start"
						disabled={!form.name || !form.url}
						onClick={() => create.mutate()}
					>
						添加
					</Button>
				</VStack>
			</Box>
			{(data?.servers ?? []).map((s) => (
				<Box key={s.id} borderWidth={1} rounded="xl" p={3}>
					<HStack justify="space-between" wrap="wrap">
						<VStack align="start" gap={0}>
							<HStack>
								<Text fontSize="sm">{s.name}</Text>
								{s.owner_id === null && <Badge>全局</Badge>}
								<Badge colorPalette={s.enabled ? "green" : "gray"}>
									{s.enabled ? "启用" : "停用"}
								</Badge>
							</HStack>
							<Text fontSize="xs" color="fg.muted">
								{s.url}
								{s.last_status ? ` · ${s.last_status}` : ""}
							</Text>
						</VStack>
						<HStack>
							<Button size="xs" variant="outline" onClick={() => test.mutate(s.id)}>
								测试并列出工具
							</Button>
							<Button
								size="xs"
								variant="outline"
								onClick={() => update.mutate({ id: s.id, data: { enabled: !s.enabled } })}
							>
								{s.enabled ? "停用" : "启用"}
							</Button>
							<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(s.id)}>
								删除
							</Button>
						</HStack>
					</HStack>
					{tools[s.id] && (
						<Code fontSize="xs" mt={2} display="block" whiteSpace="pre-wrap">
							{tools[s.id].join(", ") || "（无工具）"}
						</Code>
					)}
				</Box>
			))}
		</VStack>
	);
}

function HubPanel() {
	const qc = useQueryClient();
	const [q, setQ] = useState("");
	const [installed, setInstalled] = useState<string[]>([]);
	const { data, isLoading } = useQuery({
		queryKey: ["skillhub", q],
		queryFn: () => api.skills.hub(q),
	});
	const install = useMutation({
		mutationFn: (args: { id?: string; url?: string; name?: string }) =>
			api.skills.install(args),
		onSuccess: (res) => {
			setInstalled([...installed, res.skill.id]);
			qc.invalidateQueries({ queryKey: ["skills"] });
			toaster.success({ title: "已安装" });
		},
		onError: (e: Error) => toaster.error({ title: "安装失败", description: e.message }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<HStack>
				<Input
					size="sm"
					placeholder="搜索技能名称 / 标签"
					value={q}
					onChange={(e) => setQ(e.target.value)}
				/>
			</HStack>
			{!isLoading && data && !data.configured && (
				<Text fontSize="sm" color="fg.muted">
					管理员尚未配置 SKILLHUB_INDEX 索引地址，可先用「技能」页手动创建。
				</Text>
			)}
			{data?.error && (
				<Text fontSize="sm" color="red.500">
					{data.error}
				</Text>
			)}
			{(data?.entries ?? []).map((e) => (
				<HStack key={e.id} borderWidth={1} rounded="xl" p={3} justify="space-between">
					<VStack align="start" gap={0}>
						<Text fontSize="sm">{e.name}</Text>
						<Text fontSize="xs" color="fg.muted">
							{e.description}
						</Text>
					</VStack>
					<Button
						size="xs"
						disabled={installed.includes(e.id)}
						onClick={() => install.mutate({ id: e.id, url: e.url, name: e.name })}
					>
						{installed.includes(e.id) ? "已安装" : "安装"}
					</Button>
				</HStack>
			))}
		</VStack>
	);
}
