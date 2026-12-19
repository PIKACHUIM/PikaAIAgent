import {
	Badge,
	Box,
	Button,
	HStack,
	Heading,
	Input,
	Text,
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "~/client";
import { toaster } from "~/components/ui/toaster";
import type {
	AgentPlanStep,
	AgentRunRow,
	AgentStepStatus,
	AgentTeamRow,
	TeamRole,
} from "~/lib/api";
import { useT } from "~/lib/i18n";
import { useAuthStore } from "~/stores/auth";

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

function parseRoles(raw: string): TeamRole[] {
	const parsed = parseJson<unknown>(raw, []);
	if (!Array.isArray(parsed)) return [{ name: "", prompt: "" }];
	const roles = parsed.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const role = item as { name?: unknown; prompt?: unknown };
		return [
			{
				name: typeof role.name === "string" ? role.name : "",
				prompt: typeof role.prompt === "string" ? role.prompt : "",
			},
		];
	});
	return roles.length > 0 ? roles : [{ name: "", prompt: "" }];
}

function parsePlan(raw: string | null): AgentPlanStep[] {
	const parsed = parseJson<unknown>(raw, []);
	if (!Array.isArray(parsed)) return [];
	return parsed.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const step = item as {
			id?: unknown;
			role?: unknown;
			task?: unknown;
			status?: unknown;
			output?: unknown;
			error?: unknown;
		};
		if (typeof step.role !== "string" || typeof step.task !== "string")
			return [];
		return [
			{
				id: typeof step.id === "string" ? step.id : undefined,
				role: step.role,
				task: step.task,
				status:
					typeof step.status === "string"
						? (step.status as AgentStepStatus)
						: undefined,
				output: typeof step.output === "string" ? step.output : undefined,
				error: typeof step.error === "string" ? step.error : undefined,
			},
		];
	});
}

function statusColor(status: AgentRunRow["status"]) {
	if (status === "succeeded") return "green";
	if (status === "failed") return "red";
	if (status === "running") return "blue";
	if (status === "canceled") return "orange";
	return "gray";
}

function stepStatusColor(status?: AgentStepStatus) {
	if (status === "succeeded") return "green";
	if (status === "failed") return "red";
	if (status === "running") return "blue";
	if (status === "canceled") return "orange";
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
	const { data } = useQuery({
		queryKey: ["agent-teams"],
		queryFn: api.agents.teams,
	});
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [editing, setEditing] = useState<string | null>(null);
	const create = useMutation({
		mutationFn: () => api.agents.createTeam({ name, description }),
		onSuccess: () => {
			setName("");
			setDescription("");
			qc.invalidateQueries({ queryKey: ["agent-teams"] });
		},
		onError: (err: Error) =>
			toaster.error({
				title: t("agents.saveFailed"),
				description: err.message,
			}),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.agents.removeTeam(id),
		onSuccess: () => {
			setEditing(null);
			qc.invalidateQueries({ queryKey: ["agent-teams"] });
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
		onError: (err: Error) =>
			toaster.error({
				title: t("agents.saveFailed"),
				description: err.message,
			}),
	});
	return (
		<Box
			borderWidth={1}
			rounded="2xl"
			p={4}
			flex="0 0 360px"
			w={{ base: "full", lg: "360px" }}
		>
			<Text fontWeight="semibold" mb={3}>
				{t("agents.teams")}
			</Text>
			<VStack align="stretch" gap={2} mb={4}>
				<Input
					size="sm"
					maxLength={100}
					placeholder={t("agents.teamName")}
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<Input
					size="sm"
					maxLength={1000}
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
						{editing === team.id ? (
							<TeamEditor
								team={team}
								onDone={() => setEditing(null)}
								onCancel={() => setEditing(null)}
							/>
						) : (
							<>
								<HStack justify="space-between" gap={2}>
									<Text fontSize="sm" fontWeight="medium">
										{team.name}
									</Text>
									<HStack gap={1}>
										<Button
											size="xs"
											variant="ghost"
											onClick={() => setEditing(team.id)}
										>
											{t("agents.edit")}
										</Button>
										<Button
											size="xs"
											variant="ghost"
											colorPalette="red"
											onClick={() => remove.mutate(team.id)}
										>
											{t("common.delete")}
										</Button>
									</HStack>
								</HStack>
								<Text fontSize="xs" color="fg.muted">
									{team.description || t("agents.noDesc")}
								</Text>
								<HStack gap={1} mt={1} flexWrap="wrap">
									{parseJson<Array<{ name: string }>>(team.roles, []).map(
										(r) => (
											<Badge key={r.name} size="sm">
												{r.name}
											</Badge>
										),
									)}
								</HStack>
							</>
						)}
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

function TeamEditor({
	team,
	onDone,
	onCancel,
}: {
	team: AgentTeamRow;
	onDone: () => void;
	onCancel: () => void;
}) {
	const qc = useQueryClient();
	const t = useT();
	const [name, setName] = useState(team.name);
	const [description, setDescription] = useState(team.description ?? "");
	const [roles, setRoles] = useState<TeamRole[]>(() => parseRoles(team.roles));
	const [error, setError] = useState("");
	const save = useMutation({
		mutationFn: () =>
			api.agents.updateTeam(team.id, {
				name: name.trim(),
				description: description.trim(),
				roles: roles.map((role) => ({
					name: role.name.trim(),
					prompt: role.prompt.trim(),
				})),
			}),
		onSuccess: () => {
			setError("");
			qc.invalidateQueries({ queryKey: ["agent-teams"] });
			toaster.success({ title: t("agents.saved") });
			onDone();
		},
		onError: (err: Error) => {
			setError(err.message);
			toaster.error({
				title: t("agents.saveFailed"),
				description: err.message,
			});
		},
	});
	const submit = () => {
		const cleaned = roles.map((role) => ({
			name: role.name.trim(),
			prompt: role.prompt.trim(),
		}));
		if (!name.trim()) {
			setError(t("agents.teamName"));
			return;
		}
		if (cleaned.length === 0 || cleaned.some((role) => !role.name)) {
			setError(t("agents.roleName"));
			return;
		}
		if (new Set(cleaned.map((role) => role.name)).size !== cleaned.length) {
			setError(t("agents.rolesHint"));
			return;
		}
		setError("");
		save.mutate();
	};
	return (
		<VStack align="stretch" gap={2}>
			<Input
				size="sm"
				maxLength={100}
				placeholder={t("agents.teamName")}
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			<Input
				size="sm"
				maxLength={1000}
				placeholder={t("agents.teamDesc")}
				value={description}
				onChange={(e) => setDescription(e.target.value)}
			/>
			<Text fontSize="xs" fontWeight="semibold">
				{t("agents.roles")}
			</Text>
			<Text fontSize="xs" color="fg.muted">
				{t("agents.rolesHint")}
			</Text>
			{roles.map((role, index) => (
				<Box key={index} borderWidth={1} rounded="lg" p={2}>
					<HStack gap={2}>
						<Input
							size="xs"
							maxLength={80}
							placeholder={t("agents.roleName")}
							value={role.name}
							onChange={(e) =>
								setRoles((old) =>
									old.map((item, i) =>
										i === index ? { ...item, name: e.target.value } : item,
									),
								)
							}
						/>
						<Button
							size="xs"
							variant="ghost"
							colorPalette="red"
							disabled={roles.length <= 1}
							onClick={() =>
								setRoles((old) => old.filter((_, i) => i !== index))
							}
						>
							{t("agents.removeRole")}
						</Button>
					</HStack>
					<Textarea
						size="xs"
						rows={2}
						mt={2}
						maxLength={4000}
						placeholder={t("agents.rolePrompt")}
						value={role.prompt}
						onChange={(e) =>
							setRoles((old) =>
								old.map((item, i) =>
									i === index ? { ...item, prompt: e.target.value } : item,
								),
							)
						}
					/>
				</Box>
			))}
			<Button
				size="xs"
				variant="outline"
				disabled={roles.length >= 6}
				onClick={() => setRoles((old) => [...old, { name: "", prompt: "" }])}
			>
				{t("agents.addRole")}
			</Button>
			{error && (
				<Text role="alert" fontSize="xs" color="red.500">
					{error}
				</Text>
			)}
			<HStack>
				<Button
					size="xs"
					colorPalette="blue"
					disabled={save.isPending}
					onClick={submit}
				>
					{t("agents.save")}
				</Button>
				<Button size="xs" variant="ghost" onClick={onCancel}>
					{t("agents.cancel")}
				</Button>
			</HStack>
		</VStack>
	);
}

function RunPanel() {
	const qc = useQueryClient();
	const t = useT();
	const { data: teamData } = useQuery({
		queryKey: ["agent-teams"],
		queryFn: api.agents.teams,
	});
	const { data: modelData } = useQuery({
		queryKey: ["models"],
		queryFn: api.models,
	});
	const chatModels = (modelData?.models ?? []).filter(
		(m) => m.capabilities?.chat,
	);
	const [teamId, setTeamId] = useState("");
	const [goal, setGoal] = useState("");
	const [model, setModel] = useState("");
	const [plan, setPlan] = useState<Array<{
		role: string;
		task: string;
	}> | null>(null);
	const [activeRunId, setActiveRunId] = useState<string | null>(null);
	const effectiveTeam = teamId || teamData?.teams?.[0]?.id || "";
	const effectiveModel = model || chatModels[0]?.name || "";

	const preview = useMutation({
		mutationFn: () =>
			api.agents.plan(effectiveTeam, {
				goal: goal.trim(),
				model: effectiveModel,
			}),
		onSuccess: (res) => {
			setPlan(res.tasks);
			if (res.fallback) {
				toaster.create({
					type: "warning",
					title: t("agents.planReady"),
					description: t("agents.planFallback"),
				});
			}
		},
		onError: (err: Error) =>
			toaster.error({ title: "计划生成失败", description: err.message }),
	});

	const run = useMutation({
		mutationFn: () =>
			api.agents.run(effectiveTeam, {
				goal: goal.trim(),
				model: effectiveModel,
				plan: plan ?? undefined,
				async: true,
			}),
		onSuccess: (res) => {
			setPlan(null);
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
			setActiveRunId(res.run.id);
		},
		onError: (err: Error) => {
			toaster.error({ title: "运行失败", description: err.message });
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
	});

	const activeRun = useQuery({
		queryKey: ["agent-run", activeRunId],
		queryFn: () => api.agents.runDetail(activeRunId!),
		enabled: !!activeRunId,
		refetchInterval: (query) => {
			const status = query.state.data?.run.status;
			return activeRunId &&
				(!status || status === "running" || status === "pending")
				? 1500
				: false;
		},
	});

	const cancel = useMutation({
		mutationFn: () => api.agents.cancelRun(activeRunId!),
		onSuccess: (res) => {
			qc.setQueryData(["agent-run", activeRunId], { run: res.run });
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
		},
		onError: (err: Error) =>
			toaster.error({ title: "取消失败", description: err.message }),
	});

	const settled = activeRun.data?.run;
	useEffect(() => {
		if (
			!activeRunId ||
			!settled ||
			settled.id !== activeRunId ||
			settled.status === "running" ||
			settled.status === "pending"
		) {
			return;
		}
		if (settled.status === "succeeded") {
			toaster.success({
				title: "运行完成",
				description: settled.error_message ?? undefined,
			});
		} else if (settled.status === "failed") {
			toaster.error({
				title: "运行失败",
				description: settled.error_message ?? undefined,
			});
		} else {
			toaster.create({ type: "info", title: t("agents.canceled") });
		}
		qc.invalidateQueries({ queryKey: ["agent-runs"] });
		setActiveRunId(null);
	}, [activeRunId, settled, qc, t]);

	const activePlan = parsePlan(settled?.plan ?? null);
	const busy = !!activeRunId || run.isPending;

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
					maxLength={8000}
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
						disabled={
							!effectiveTeam ||
							!effectiveModel ||
							!goal.trim() ||
							preview.isPending ||
							busy
						}
						onClick={() => preview.mutate()}
					>
						{preview.isPending ? t("agents.planning") : t("agents.preview")}
					</Button>
					<Button
						flex="1"
						colorPalette="blue"
						disabled={!effectiveTeam || !effectiveModel || !goal.trim() || busy}
						onClick={() => run.mutate()}
					>
						{busy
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
				{activeRunId && (
					<Box borderWidth={1} rounded="xl" p={3} bg="bg.subtle">
						<HStack justify="space-between" align="center">
							<Text fontSize="xs" fontWeight="semibold">
								{t("agents.running")}
							</Text>
							<Button
								size="xs"
								variant="outline"
								disabled={cancel.isPending}
								onClick={() => cancel.mutate()}
							>
								{t("agents.cancelRun")}
							</Button>
						</HStack>
						{settled?.error_message && settled.status === "failed" && (
							<Text fontSize="xs" color="red.500" mt={1}>
								{settled.error_message}
							</Text>
						)}
						{activePlan.length > 0 ? (
							<PlanSteps steps={activePlan} />
						) : (
							<Text fontSize="xs" color="fg.muted" mt={2}>
								{t("agents.planningRun")}
							</Text>
						)}
						{activeRun.error && (
							<Text role="alert" fontSize="xs" color="red.500" mt={2}>
								{activeRun.error.message}
							</Text>
						)}
					</Box>
				)}
			</VStack>
		</Box>
	);
}

function PlanSteps({ steps }: { steps: AgentPlanStep[] }) {
	const t = useT();
	const labels: Record<AgentStepStatus, string> = {
		pending: t("agents.stepPending"),
		running: t("agents.stepRunning"),
		succeeded: t("agents.stepSucceeded"),
		failed: t("agents.stepFailed"),
		canceled: t("agents.stepCanceled"),
	};
	return (
		<VStack align="stretch" gap={2} mt={2}>
			{steps.map((step, index) => (
				<Box
					key={step.id ?? `${step.role}-${index}`}
					bg="bg"
					rounded="lg"
					p={2}
				>
					<HStack justify="space-between" gap={2} align="start">
						<Text fontSize="xs" fontWeight="semibold">
							{step.role}
						</Text>
						{step.status && (
							<Badge size="sm" colorPalette={stepStatusColor(step.status)}>
								{labels[step.status] ?? step.status}
							</Badge>
						)}
					</HStack>
					<Text fontSize="xs">{step.task}</Text>
					{step.error && (
						<Text fontSize="xs" color="red.500" whiteSpace="pre-wrap" mt={1}>
							{step.error}
						</Text>
					)}
					{step.output && (
						<Text fontSize="xs" color="fg.muted" whiteSpace="pre-wrap" mt={1}>
							{step.output}
						</Text>
					)}
				</Box>
			))}
		</VStack>
	);
}

function RunHistory() {
	const qc = useQueryClient();
	const t = useT();
	const { data } = useQuery({
		queryKey: ["agent-runs"],
		queryFn: api.agents.runs,
		refetchInterval: (query) =>
			query.state.data?.runs.some(
				(run) => run.status === "running" || run.status === "pending",
			)
				? 1500
				: false,
	});
	const cancel = useMutation({
		mutationFn: (id: string) => api.agents.cancelRun(id),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: ["agent-runs"] });
			qc.invalidateQueries({ queryKey: ["agent-run"] });
		},
		onError: (err: Error) =>
			toaster.error({ title: "取消失败", description: err.message }),
	});
	return (
		<Box borderWidth={1} rounded="2xl" p={4}>
			<Text fontWeight="semibold" mb={3}>
				{t("agents.history")}
			</Text>
			<VStack align="stretch" gap={2}>
				{(data?.runs ?? []).map((r) => (
					<RunRow
						key={r.id}
						run={r}
						onCancel={() => cancel.mutate(r.id)}
						canceling={cancel.isPending && cancel.variables === r.id}
					/>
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

function RunRow({
	run,
	onCancel,
	canceling,
}: {
	run: AgentRunRow;
	onCancel: () => void;
	canceling: boolean;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const plan = parsePlan(run.plan);
	const running = run.status === "running" || run.status === "pending";
	return (
		<Box borderWidth={1} rounded="xl" p={3}>
			<HStack justify="space-between" align="start" gap={2}>
				<HStack gap={2} flexWrap="wrap" align="center">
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
				<HStack gap={1}>
					{running && (
						<Button
							size="xs"
							variant="outline"
							disabled={canceling}
							onClick={onCancel}
						>
							{t("agents.cancelRun")}
						</Button>
					)}
					<Button size="xs" variant="ghost" onClick={() => setOpen(!open)}>
						{open ? t("agents.collapse") : t("agents.details")}
					</Button>
				</HStack>
			</HStack>
			{run.error_message && (
				<Text fontSize="xs" color="red.500" mt={1}>
					{run.error_message}
				</Text>
			)}
			{open && (
				<VStack align="stretch" gap={2} mt={2}>
					{plan.length > 0 ? (
						<PlanSteps steps={plan} />
					) : running ? (
						<Text fontSize="xs" color="fg.muted">
							{t("agents.planningRun")}
						</Text>
					) : null}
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
