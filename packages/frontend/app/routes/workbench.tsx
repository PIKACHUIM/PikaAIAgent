import { useState } from "react";
import {
	Badge,
	Box,
	Button,
	Heading,
	HStack,
	Input,
	SimpleGrid,
	Spinner,
	Text,
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";
import type { MemoryRow } from "~/lib/api";

type Tab = "today" | "notes" | "tasks" | "project" | "memory" | "automation";

const TABS: Array<{ key: Tab; label: string }> = [
	{ key: "today", label: "今日" },
	{ key: "notes", label: "笔记" },
	{ key: "tasks", label: "任务" },
	{ key: "project", label: "项目" },
	{ key: "memory", label: "记忆" },
	{ key: "automation", label: "自动化" },
];

export default function Workbench() {
	const user = useAuthStore((s) => s.user);
	const [tab, setTab] = useState<Tab>("today");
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
				<Heading size="lg">工作台</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						返回对话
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
			{tab === "today" && <Today />}
			{tab === "notes" && <Notes />}
			{tab === "tasks" && <Tasks />}
			{tab === "project" && <Projects />}
			{tab === "memory" && <MemoryPanel />}
			{tab === "automation" && <Automations />}
		</VStack>
	);
}

function Today() {
	const { data: me } = useQuery({ queryKey: ["me"], queryFn: api.me });
	const { data: tasks } = useQuery({ queryKey: ["tasks"], queryFn: api.tasks.list });
	const { data: notes } = useQuery({ queryKey: ["notes"], queryFn: api.notes.list });
	const { data: automations } = useQuery({
		queryKey: ["automations"],
		queryFn: api.automations.list,
	});
	const list = tasks?.tasks ?? [];
	const today = new Date().toISOString().slice(0, 10);
	const dueToday = list.filter((t) => t.due_at?.slice(0, 10) === today);
	const openTasks = list.filter((t) => t.status !== "done");
	const enabledAutomations = (automations?.automations ?? []).filter((a) => a.enabled);
	return (
		<VStack align="stretch" gap={3}>
			<SimpleGrid columns={{ base: 1, md: 2, lg: 4 }} gap={3}>
				<StatBox label="待办任务" value={`${openTasks.length}`} hint={`今日到期 ${dueToday.length}`} />
				<StatBox label="笔记" value={`${notes?.notes.length ?? 0}`} hint="最近记录" />
				<StatBox
					label="自动化"
					value={`${enabledAutomations.length}`}
					hint={`共 ${automations?.automations.length ?? 0} 条`}
				/>
				<StatBox
					label="余额"
					value={`¥${((me?.user.balance_micros ?? 0) / 1_000_000).toFixed(2)}`}
					hint={
						me?.subscriptions?.length
							? `订阅剩余 ¥${(me.subscriptions[0].remaining_quota_micros / 1_000_000).toFixed(2)}`
							: "无有效订阅"
					}
				/>
			</SimpleGrid>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Text fontWeight="semibold" mb={2}>
					今日重点
				</Text>
				<VStack align="stretch" gap={1}>
					{dueToday.map((task) => (
						<HStack key={task.id} justify="space-between">
							<Text fontSize="sm">{task.title}</Text>
							<Badge colorPalette={task.priority >= 2 ? "red" : "gray"}>
								{task.status}
							</Badge>
						</HStack>
					))}
					{!dueToday.length && (
						<Text fontSize="sm" color="fg.muted">
							今天没有到期任务。
						</Text>
					)}
				</VStack>
			</Box>
			<HStack gap={2} flexWrap="wrap">
				<Link to="/agents">
					<Button size="sm" variant="outline">
						Agent 团队
					</Button>
				</Link>
				<Link to="/recharge">
					<Button size="sm" variant="outline">
						充值中心
					</Button>
				</Link>
				<Link to="/workspaces">
					<Button size="sm" variant="outline">
						工作空间
					</Button>
				</Link>
			</HStack>
		</VStack>
	);
}

function StatBox(props: { label: string; value: string; hint: string }) {
	return (
		<Box borderWidth={1} rounded="2xl" p={4}>
			<Text fontSize="xs" color="fg.muted">
				{props.label}
			</Text>
			<Text fontSize="2xl" fontWeight="bold">
				{props.value}
			</Text>
			<Text fontSize="xs" color="fg.muted">
				{props.hint}
			</Text>
		</Box>
	);
}

function Notes() {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["notes"], queryFn: api.notes.list });
	const [title, setTitle] = useState("");
	const [content, setContent] = useState("");
	const create = useMutation({
		mutationFn: () => api.notes.create({ title, content }),
		onSuccess: () => {
			setTitle("");
			setContent("");
			qc.invalidateQueries({ queryKey: ["notes"] });
		},
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.notes.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["notes"] }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Input
					size="sm"
					placeholder="标题"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					mb={2}
				/>
				<Textarea
					size="sm"
					rows={4}
					placeholder="内容"
					value={content}
					onChange={(e) => setContent(e.target.value)}
				/>
				<Button size="sm" mt={2} onClick={() => create.mutate()} disabled={!title && !content}>
					保存笔记
				</Button>
			</Box>
			{(data?.notes ?? []).map((n) => (
				<Box key={n.id} borderWidth={1} rounded="xl" p={3}>
					<HStack justify="space-between">
						<Text fontSize="sm">{n.title || "无标题"}</Text>
						<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(n.id)}>
							删除
						</Button>
					</HStack>
					<Text fontSize="xs" color="fg.muted" whiteSpace="pre-wrap">
						{n.content}
					</Text>
				</Box>
			))}
		</VStack>
	);
}

function Tasks() {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["tasks"], queryFn: api.tasks.list });
	const [title, setTitle] = useState("");
	const create = useMutation({
		mutationFn: () => api.tasks.create({ title }),
		onSuccess: () => {
			setTitle("");
			qc.invalidateQueries({ queryKey: ["tasks"] });
		},
	});
	const update = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.tasks.update(args.id, args.data),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["tasks"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.tasks.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["tasks"] }),
	});
	const nextStatus = (s: string) => (s === "todo" ? "doing" : s === "doing" ? "done" : "todo");
	return (
		<VStack align="stretch" gap={3}>
			<HStack>
				<Input
					size="sm"
					placeholder="新任务"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
				/>
				<Button size="sm" disabled={!title.trim()} onClick={() => create.mutate()}>
					添加
				</Button>
			</HStack>
			{(data?.tasks ?? []).map((t) => (
				<HStack key={t.id} borderWidth={1} rounded="xl" p={3} justify="space-between">
					<HStack>
						<Button
							size="xs"
							variant="outline"
							onClick={() => update.mutate({ id: t.id, data: { status: nextStatus(t.status) } })}
						>
							{t.status}
						</Button>
						<Text fontSize="sm" textDecoration={t.status === "done" ? "line-through" : "none"}>
							{t.title}
						</Text>
					</HStack>
					<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(t.id)}>
						删除
					</Button>
				</HStack>
			))}
		</VStack>
	);
}

function Projects() {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["projects"], queryFn: api.projects.list });
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const create = useMutation({
		mutationFn: () => api.projects.create({ name, description }),
		onSuccess: () => {
			setName("");
			setDescription("");
			qc.invalidateQueries({ queryKey: ["projects"] });
		},
	});
	const update = useMutation({
		mutationFn: (args: { id: string; status: string }) =>
			api.projects.update(args.id, { status: args.status }),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.projects.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Input
					size="sm"
					placeholder="项目名称"
					value={name}
					onChange={(e) => setName(e.target.value)}
					mb={2}
				/>
				<Input
					size="sm"
					placeholder="一句话描述"
					value={description}
					onChange={(e) => setDescription(e.target.value)}
					mb={2}
				/>
				<Button size="sm" disabled={!name.trim()} onClick={() => create.mutate()}>
					创建项目
				</Button>
			</Box>
			{(data?.projects ?? []).map((p) => (
				<Box key={p.id} borderWidth={1} rounded="xl" p={3}>
					<HStack justify="space-between" flexWrap="wrap">
						<HStack gap={2}>
							<Text fontSize="sm" fontWeight="medium">
								{p.name}
							</Text>
							<Badge colorPalette={p.status === "active" ? "green" : "gray"}>
								{p.status}
							</Badge>
						</HStack>
						<HStack gap={1}>
							<Button
								size="xs"
								variant="ghost"
								onClick={() =>
									update.mutate({
										id: p.id,
										status: p.status === "active" ? "archived" : "active",
									})
								}
							>
								{p.status === "active" ? "归档" : "启用"}
							</Button>
							<Button
								size="xs"
								variant="ghost"
								colorPalette="red"
								onClick={() => remove.mutate(p.id)}
							>
								删除
							</Button>
						</HStack>
					</HStack>
					<Text fontSize="xs" color="fg.muted">
						{p.description || "无描述"}
					</Text>
				</Box>
			))}
			{!data?.projects?.length && (
				<Text fontSize="sm" color="fg.muted">
					还没有项目，先创建一个。
				</Text>
			)}
		</VStack>
	);
}

function MemoryPanel() {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["memories"], queryFn: api.memories.list });
	const [key, setKey] = useState("");
	const [content, setContent] = useState("");
	const upsert = useMutation({
		mutationFn: () => api.memories.upsert({ key, content }),
		onSuccess: (res) => {
			setKey("");
			setContent("");
			qc.invalidateQueries({ queryKey: ["memories"] });
			if (res.conflict) {
				toaster.create({
					type: "warning",
					title: "已覆盖同名记忆",
					description: `旧值：${res.conflict.previous}`,
				});
			} else {
				toaster.success({ title: "已保存" });
			}
		},
		onError: (e: Error) => toaster.error({ title: "保存失败", description: e.message }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.memories.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["memories"] }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Text fontSize="xs" color="fg.muted" mb={2}>
					记忆会在每次对话中注入系统提示；同名 key 覆盖时保留历史版本并提示旧值。
				</Text>
				<Input
					size="sm"
					placeholder="键，如 我的技术栈"
					value={key}
					onChange={(e) => setKey(e.target.value)}
					mb={2}
				/>
				<Textarea
					size="sm"
					rows={3}
					placeholder="值，如 主要使用 TypeScript + Cloudflare Workers"
					value={content}
					onChange={(e) => setContent(e.target.value)}
				/>
				<Button
					size="sm"
					mt={2}
					disabled={!key.trim() || !content.trim() || upsert.isPending}
					onClick={() => upsert.mutate()}
				>
					保存记忆
				</Button>
			</Box>
			{(data?.memories ?? []).map((m) => (
				<MemoryItem key={m.id} memory={m} onRemove={() => remove.mutate(m.id)} />
			))}
		</VStack>
	);
}

function MemoryItem(props: { memory: MemoryRow; onRemove: () => void }) {
	const [open, setOpen] = useState(false);
	const { data, isLoading } = useQuery({
		queryKey: ["memory-versions", props.memory.id],
		queryFn: () => api.memories.versions(props.memory.id),
		enabled: open,
	});
	return (
		<Box borderWidth={1} rounded="xl" p={3}>
			<HStack justify="space-between">
				<VStack align="start" gap={0}>
					<Badge>{props.memory.key}</Badge>
					<Text fontSize="sm">{props.memory.content}</Text>
				</VStack>
				<HStack gap={1}>
					<Button size="xs" variant="ghost" onClick={() => setOpen(!open)}>
						{open ? "收起历史" : "历史"}
					</Button>
					<Button size="xs" variant="ghost" colorPalette="red" onClick={props.onRemove}>
						删除
					</Button>
				</HStack>
			</HStack>
			{open && (
				<VStack align="stretch" gap={1} mt={2} bg="bg.subtle" rounded="lg" p={2}>
					{isLoading && <Spinner size="xs" />}
					{(data?.versions ?? []).map((v) => (
						<Box key={v.id}>
							<Text fontSize="xs" color="fg.muted">
								{v.created_at.slice(0, 19).replace("T", " ")}
							</Text>
							<Text fontSize="sm" whiteSpace="pre-wrap">
								{v.content}
							</Text>
						</Box>
					))}
					{!isLoading && !data?.versions?.length && (
						<Text fontSize="xs" color="fg.muted">
							暂无历史版本
						</Text>
					)}
				</VStack>
			)}
		</Box>
	);
}

function Automations() {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["automations"], queryFn: api.automations.list });
	const [form, setForm] = useState({ name: "", prompt: "", cron: "0 9 * * *" });
	const create = useMutation({
		mutationFn: () =>
			api.automations.create({
				name: form.name,
				prompt: form.prompt,
				schedule_cron: form.cron,
			}),
		onSuccess: () => {
			setForm({ name: "", prompt: "", cron: "0 9 * * *" });
			qc.invalidateQueries({ queryKey: ["automations"] });
			toaster.success({ title: "已创建" });
		},
		onError: (e: Error) => toaster.error({ title: "创建失败", description: e.message }),
	});
	const update = useMutation({
		mutationFn: (args: { id: string; data: Record<string, unknown> }) =>
			api.automations.update(args.id, args.data),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["automations"] }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.automations.remove(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: ["automations"] }),
	});
	return (
		<VStack align="stretch" gap={3}>
			<Box borderWidth={1} rounded="2xl" p={4}>
				<Text fontSize="xs" color="fg.muted" mb={2}>
					定义例行任务（Cron 表达式）。当前版本保存配置，自动执行将在任务调度阶段接入。
				</Text>
				<Input
					size="sm"
					placeholder="名称"
					value={form.name}
					onChange={(e) => setForm({ ...form, name: e.target.value })}
					mb={2}
				/>
				<Textarea
					size="sm"
					rows={3}
					placeholder="每次执行时发送给模型的提示"
					value={form.prompt}
					onChange={(e) => setForm({ ...form, prompt: e.target.value })}
					mb={2}
				/>
				<HStack>
					<Input
						size="sm"
						placeholder="Cron"
						value={form.cron}
						onChange={(e) => setForm({ ...form, cron: e.target.value })}
					/>
					<Button size="sm" disabled={!form.name || !form.prompt} onClick={() => create.mutate()}>
						创建
					</Button>
				</HStack>
			</Box>
			{(data?.automations ?? []).map((a) => (
				<HStack key={a.id} borderWidth={1} rounded="xl" p={3} justify="space-between">
					<VStack align="start" gap={0}>
						<HStack>
							<Text fontSize="sm">{a.name}</Text>
							<Badge colorPalette={a.enabled ? "green" : "gray"}>
								{a.enabled ? "启用" : "停用"}
							</Badge>
						</HStack>
						<Text fontSize="xs" color="fg.muted">
							{a.schedule_cron} · {a.prompt.slice(0, 80)}
						</Text>
					</VStack>
					<HStack>
						<Button
							size="xs"
							variant="outline"
							onClick={() => update.mutate({ id: a.id, data: { enabled: !a.enabled } })}
						>
							{a.enabled ? "停用" : "启用"}
						</Button>
						<Button size="xs" variant="ghost" colorPalette="red" onClick={() => remove.mutate(a.id)}>
							删除
						</Button>
					</HStack>
				</HStack>
			))}
		</VStack>
	);
}
