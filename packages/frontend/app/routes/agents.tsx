import { useState, type CSSProperties } from "react";
import {
	Badge,
	Box,
	Button,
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
import type { AgentRunRow } from "~/lib/api";
import { useT } from "~/lib/i18n";

const selectStyle: CSSProperties = {
	border: "1px solid var(--chakra-colors-border)",
	borderRadius: 8,
	padding: "6px 8px",
	fontSize: 14,
	background: "transparent",
	color: "inherit",
};

function parseJson<T>(raw: string | null, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

function statusColor(status: AgentRunRow["status"]) {
	if (status === "succeeded") return "green";
	if (status === "failed") return "red";
	if (status === "running") return "blue";
	return "gray";
}

export default function Agents() {
	const user = useAuthStore((s) => s.user);
	const t = useT();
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
		<VStack align="stretch" gap={5} p={{ base: 4, md: 8 }} maxW="6xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">{t("agents.title")}</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						{t("agents.back")}
					</Button>
				</Link>
			</HStack>
			<HStack align="start" gap={5} flexWrap={{ base: "wrap", lg: "nowrap" }}>
				<TeamList />
				<RunPanel />
			</HStack>
			<RunHistory />
		</VStack>
	);
}

function TeamList() {
	const qc = useQueryClient();
	const t = useT();
	const { data } = useQuery({ queryKey: ["agent-teams"], queryFn: api.agents.teams });
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const create = useMutation({
		mutationFn: () => api.agents.createTeam({ name, description }),
		onSuccess: () => {
			setName("");
			setDescription("");
			qc.invalidateQueries({ queryKey: ["agent-teams"] });
		},
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.agents.removeTeam(id),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: ["agent-teams"] });
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
	});
	return (
		<Box borderWidth={1} rounded="2xl" p={4} flex="0 0 320px" w={{ base: "full", lg: "320px" }}>
			<Text fontWeight="semibold" mb={3}>
				{t("agents.teams")}
			</Text>
			<VStack align="stretch" gap={2} mb={4}>
				<Input
					size="sm"
					placeholder={t("agents.teamName")}
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<Input
					size="sm"
					placeholder={t("agents.teamDesc")}
					value={description}
					onChange={(e) => setDescription(e.target.value)}
				/>
				<Button
					size="sm"
					disabled={!name.trim() || create.isPending}
					onClick={() => create.mutate()}
				>
					{t("agents.create")}
				</Button>
			</VStack>
			<VStack align="stretch" gap={2}>
				{(data?.teams ?? []).map((team) => (
					<Box key={team.id} borderWidth={1} rounded="xl" p={3}>
						<HStack justify="space-between">
							<Text fontSize="sm" fontWeight="medium">
								{team.name}
							</Text>
							<Button
								size="xs"
								variant="ghost"
								colorPalette="red"
								onClick={() => remove.mutate(team.id)}
							>
								{t("common.delete")}
							</Button>
						</HStack>
						<Text fontSize="xs" color="fg.muted">
							{team.description || t("agents.noDesc")}
						</Text>
						<HStack gap={1} mt={1} flexWrap="wrap">
							{parseJson<Array<{ name: string }>>(team.roles, []).map((r) => (
								<Badge key={r.name} size="sm">
									{r.name}
								</Badge>
							))}
						</HStack>
					</Box>
				))}
				{!data?.teams?.length && (
					<Text fontSize="sm" color="fg.muted">
						{t("agents.noTeam")}
					</Text>
				)}
			</VStack>
		</Box>
	);
}

function RunPanel() {
	const qc = useQueryClient();
	const t = useT();
	const { data: teamData } = useQuery({
		queryKey: ["agent-teams"],
		queryFn: api.agents.teams,
	});
	const { data: modelData } = useQuery({ queryKey: ["models"], queryFn: api.models });
	const chatModels = (modelData?.models ?? []).filter((m) => m.capabilities?.chat);
	const [teamId, setTeamId] = useState("");
	const [goal, setGoal] = useState("");
	const [model, setModel] = useState("");
	const [plan, setPlan] = useState<Array<{ role: string; task: string }> | null>(null);
	const effectiveTeam = teamId || teamData?.teams?.[0]?.id || "";
	const effectiveModel = model || chatModels[0]?.name || "";

	const preview = useMutation({
		mutationFn: () =>
			api.agents.plan(effectiveTeam, { goal: goal.trim(), model: effectiveModel }),
		onSuccess: (res) => setPlan(res.tasks),
		onError: (err: Error) =>
			toaster.error({ title: "计划生成失败", description: err.message }),
	});

	const run = useMutation({
		mutationFn: () =>
			api.agents.run(effectiveTeam, {
				goal: goal.trim(),
				model: effectiveModel,
				plan: plan ?? undefined,
			}),
		onSuccess: (res) => {
			toaster.success({
				title: res.run.status === "failed" ? "运行失败" : "运行完成",
				description: res.run.error_message ?? undefined,
			});
			setPlan(null);
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
		onError: (err: Error) => {
			toaster.error({ title: "运行失败", description: err.message });
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
	});

	return (
		<Box borderWidth={1} rounded="2xl" p={4} flex="1">
			<Text fontWeight="semibold" mb={3}>
				{t("agents.run")}
			</Text>
			<VStack align="stretch" gap={2}>
				<select
					value={effectiveTeam}
					onChange={(e) => {
						setTeamId(e.target.value);
						setPlan(null);
					}}
					style={selectStyle}
				>
					{(teamData?.teams ?? []).map((t) => (
						<option key={t.id} value={t.id}>
							{t.name}
						</option>
					))}
				</select>
				<select
					value={effectiveModel}
					onChange={(e) => {
						setModel(e.target.value);
						setPlan(null);
					}}
					style={selectStyle}
				>
					{chatModels.map((m) => (
						<option key={m.id} value={m.name}>
							{m.display_name || m.name}
						</option>
					))}
				</select>
				<Textarea
					size="sm"
					rows={6}
					placeholder={t("agents.goal")}
					value={goal}
					onChange={(e) => {
						setGoal(e.target.value);
						setPlan(null);
					}}
				/>
				{plan && (
					<Box borderWidth={1} rounded="xl" p={3} bg="bg.subtle">
						<Text fontSize="xs" fontWeight="semibold" mb={2}>
							{t("agents.planReady")}
						</Text>
						<VStack align="stretch" gap={1}>
							{plan.map((step, idx) => (
								<Text key={`${step.role}-${idx}`} fontSize="xs">
									{idx + 1}. [{step.role}] {step.task}
								</Text>
							))}
						</VStack>
					</Box>
				)}
				<HStack>
					<Button
						size="sm"
						variant="outline"
						disabled={!effectiveTeam || !effectiveModel || !goal.trim() || preview.isPending}
						onClick={() => preview.mutate()}
					>
						{preview.isPending ? t("agents.planning") : t("agents.preview")}
					</Button>
					<Button
						flex="1"
						colorPalette="blue"
						disabled={!effectiveTeam || !effectiveModel || !goal.trim() || run.isPending}
						onClick={() => run.mutate()}
					>
						{run.isPending
							? t("agents.running")
							: plan
								? t("agents.confirmRun")
								: t("agents.start")}
					</Button>
				</HStack>
				{!chatModels.length && (
					<Text fontSize="xs" color="fg.muted">
						{t("agents.noModel")}
					</Text>
				)}
			</VStack>
		</Box>
	);
}

function RunHistory() {
	const t = useT();
	const { data } = useQuery({ queryKey: ["agent-runs"], queryFn: api.agents.runs });
	return (
		<Box borderWidth={1} rounded="2xl" p={4}>
			<Text fontWeight="semibold" mb={3}>
				{t("agents.history")}
			</Text>
			<VStack align="stretch" gap={2}>
				{(data?.runs ?? []).map((r) => (
					<RunRow key={r.id} run={r} />
				))}
				{!data?.runs?.length && (
					<Text fontSize="sm" color="fg.muted">
						{t("agents.noRuns")}
					</Text>
				)}
			</VStack>
		</Box>
	);
}

function RunRow({ run }: { run: AgentRunRow }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const plan = parseJson<Array<{ role: string; task: string; output: string }>>(
		run.plan,
		[],
	);
	return (
		<Box borderWidth={1} rounded="xl" p={3}>
			<HStack justify="space-between">
				<HStack gap={2} flexWrap="wrap">
					<Badge colorPalette={statusColor(run.status)} size="sm">
						{run.status}
					</Badge>
					<Text fontSize="sm" fontWeight="medium">
						{run.goal}
					</Text>
					<Text fontSize="xs" color="fg.muted">
						{run.model} · {(run.cost_micros / 1_000_000).toFixed(4)} 元
					</Text>
				</HStack>
				<Button size="xs" variant="ghost" onClick={() => setOpen(!open)}>
					{open ? t("agents.collapse") : t("agents.details")}
				</Button>
			</HStack>
			{run.error_message && (
				<Text fontSize="xs" color="red.500" mt={1}>
					{run.error_message}
				</Text>
			)}
			{open && (
				<VStack align="stretch" gap={2} mt={2}>
					{plan.map((step) => (
						<Box key={`${step.role}-${step.task}`} bg="bg.subtle" rounded="lg" p={2}>
							<Text fontSize="xs" fontWeight="semibold">
								{step.role}
							</Text>
							<Text fontSize="xs" whiteSpace="pre-wrap">
								{step.task}
							</Text>
							{step.output && (
								<Text fontSize="xs" color="fg.muted" whiteSpace="pre-wrap" mt={1}>
									{step.output}
								</Text>
							)}
						</Box>
					))}
					{run.result && (
						<Box borderWidth={1} rounded="lg" p={2}>
							<Text fontSize="xs" fontWeight="semibold" mb={1}>
								{t("agents.final")}
							</Text>
							<Text fontSize="xs" whiteSpace="pre-wrap">
								{run.result}
							</Text>
						</Box>
					)}
				</VStack>
			)}
		</Box>
	);
}
