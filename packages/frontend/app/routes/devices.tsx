import {
	Badge,
	Box,
	Button,
	Code,
	Heading,
	HStack,
	Text,
	Input,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
	recentSession,
	saveRecent,
	type RecentSession,
} from "~/lib/remote-recent";
import { WorkspaceConfig } from "~/components/workspace-config";
import { RemoteFiles } from "~/components/remote-files";
import {
	RemoteConversations,
	type RemoteSession,
	type Runtime,
} from "~/components/remote-conversations";
import { getDisplayApiBase, request } from "~/lib/api";
import { useAuthStore } from "~/stores/auth";

const prefix = "/api/remote/v1";

type Device = {
	id: string;
	name: string;
	platform: string;
	last_seen_at: string | null;
	presence: "unknown" | "online" | "offline";
};

const presenceLabel = {
	unknown: "连接状态未知",
	online: "在线",
	offline: "离线",
};

export default function Devices() {
	const user = useAuthStore((state) => state.user);
	return user ? (
		<DeviceManager key={user.id} userId={user.id} />
	) : (
		<VStack p={8}>
			<Heading size="md">设备管理</Heading>
			<Link to="/signin">登录后管理设备</Link>
		</VStack>
	);
}

function DeviceManager({ userId }: { userId: string }) {
	const base = getDisplayApiBase();
	const queryKey = ["remote-devices", base, userId];
	const cache = useQueryClient();
	const [selected, select] = useState<Device | null>(null);
	const [search] = useSearchParams();
	const target = recentSession(Object.fromEntries(search));
	const [inspecting, inspect] = useState<string | null>(
		target?.device_id ?? null,
	);
	const devices = useQuery({
		queryKey,
		queryFn: ({ signal }) =>
			request<{ devices: Device[] }>(`${prefix}/devices`, { signal }),
	});
	const pairing = useMutation({
		mutationFn: () =>
			request<{ code: string; expires_at: string }>(`${prefix}/pairings`, {
				method: "POST",
			}),
	});
	const revoke = useMutation({
		mutationFn: (device: Device) =>
			request<void>(`${prefix}/devices/${device.id}`, { method: "DELETE" }),
		onSuccess: () => {
			select(null);
			return cache.invalidateQueries({ queryKey });
		},
	});

	return (
		<VStack
			align="stretch"
			maxW="100%"
			w="100%"
			mx="auto"
			p={{ base: 4, md: 8 }}
			gap={5}
		>
			<HStack justify="space-between" flexWrap="wrap">
				<Heading size="lg">设备管理</Heading>
				<Button
					colorPalette="blue"
					minH="11"
					loading={pairing.isPending}
					onClick={() => pairing.mutate()}
				>
					生成配对码
				</Button>
			</HStack>
			{pairing.error && (
				<Text role="alert" color="fg.error">
					{pairing.error.message}
				</Text>
			)}
			{pairing.data && (
				<VStack
					role="status"
					align="stretch"
					borderWidth="1px"
					rounded="md"
					p={4}
					gap={2}
				>
					<Text fontWeight="medium">在要配对的设备上运行节点命令</Text>
					<Code overflowWrap="anywhere">sahayi-node pair --server {base}</Code>
					<Text>
						按提示输入 <Code fontSize="md">{pairing.data.code}</Code>
					</Text>
					<Text fontSize="sm" color="fg.muted">
						{new Date(pairing.data.expires_at).toLocaleTimeString()}{" "}
						到期。配对完成后刷新设备列表。
					</Text>
					<Text fontSize="sm">
						在设备上运行{" "}
						<Code>sahayi-node serve --workspace &quot;项目目录&quot;</Code>{" "}
						以共享工作区。需要远程保存时，加上 <Code>--allow-writes</Code>。
					</Text>
				</VStack>
			)}
			<HStack justify="space-between">
				<Heading size="sm">已配对设备</Heading>
				<Button
					size="sm"
					minH="11"
					variant="outline"
					loading={devices.isFetching}
					onClick={() => devices.refetch()}
				>
					刷新设备
				</Button>
			</HStack>
			{search.size > 0 && !target && <Text role="alert">设备对话链接无效</Text>}
			{target &&
				devices.data &&
				!devices.data.devices.some((d) => d.id === target.device_id) && (
					<Text role="alert">无法恢复：设备已撤销或不属于当前账号。</Text>
				)}
			{devices.isPending && <Text role="status">正在读取设备…</Text>}
			{devices.error && (
				<Text role="alert" color="fg.error">
					{devices.error.message}
				</Text>
			)}
			{devices.data?.devices.length === 0 && (
				<Box borderWidth="1px" rounded="md" p={5}>
					<Text color="fg.muted">还没有设备。生成配对码来添加第一台设备。</Text>
				</Box>
			)}
			{devices.data?.devices.map((device) => (
				<Box key={device.id} borderWidth="1px" rounded="md" p={4}>
					<HStack justify="space-between" gap={3} flexWrap="wrap">
						<Box minW={0}>
							<Text fontWeight="medium" overflowWrap="anywhere">
								{device.name}
							</Text>
							<Text fontSize="sm" color="fg.muted">
								{device.platform} ·{" "}
								<Badge variant="subtle">{presenceLabel[device.presence]}</Badge>
							</Text>
							{device.last_seen_at && (
								<Text fontSize="sm" color="fg.muted">
									最近连接请求 {new Date(device.last_seen_at).toLocaleString()}
								</Text>
							)}
						</Box>
						<Button
							size="sm"
							minH="11"
							variant="outline"
							onClick={() =>
								inspect(inspecting === device.id ? null : device.id)
							}
						>
							{inspecting === device.id ? "关闭工作台" : "打开工作台"}
						</Button>
						{selected?.id !== device.id && (
							<Button
								size="sm"
								minH="11"
								variant="ghost"
								disabled={revoke.isPending}
								onClick={() => {
									revoke.reset();
									select(device);
								}}
							>
								撤销设备
							</Button>
						)}
					</HStack>
					{inspecting === device.id && (
						<RuntimeStatus
							deviceId={device.id}
							target={target?.device_id === device.id ? target : null}
							onOpened={(workspace_id, runtime_id, session_id) =>
								saveRecent(base, userId, {
									device_id: device.id,
									workspace_id,
									runtime_id,
									session_id,
								})
							}
						/>
					)}
					{selected?.id === device.id && (
						<VStack align="stretch" mt={3} gap={2}>
							<Text>撤销后，这台设备需要重新配对。</Text>
							{revoke.error && (
								<Text role="alert" color="fg.error">
									{revoke.error.message}
								</Text>
							)}
							<HStack justify="end">
								<Button
									minH="11"
									variant="ghost"
									disabled={revoke.isPending}
									onClick={() => select(null)}
								>
									取消
								</Button>
								<Button
									minH="11"
									colorPalette="red"
									loading={revoke.isPending}
									onClick={() => revoke.mutate(device)}
								>
									确认撤销
								</Button>
							</HStack>
						</VStack>
					)}
				</Box>
			))}
		</VStack>
	);
}

function RuntimeStatus({
	deviceId,
	target,
	onOpened,
}: {
	deviceId: string;
	target: RecentSession | null;
	onOpened: (
		workspace: string,
		runtime: string,
		session: string,
	) => Promise<void>;
}) {
	const [hasInventory, receivedInventory] = useState(false);
	const channel = useRef<WebSocket | null>(null);
	const [connection, setConnection] = useState<WebSocket | null>(null);
	const reconnectCount = useRef(0);
	const [screen, setScreen] = useState<{
		id: string;
		text: string;
		replyAvailable?: boolean;
	} | null>(null);
	const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
	const replyText = screen ? (replyDrafts[screen.id] ?? "") : "";
	const [replyStatus, setReplyStatus] = useState("");
	const pendingReply = useRef<{
		id: string;
		sessionId: string;
		timer: ReturnType<typeof setTimeout>;
	} | null>(null);
	const [attempt, retry] = useState(0);
	const [status, setStatus] = useState("正在连接…");
	const [runtimes, setRuntimes] = useState<Runtime[]>([]);
	const [sessions, setSessions] = useState<RemoteSession[]>([]);
	const [workspaces, setWorkspaces] = useState<
		{
			id: string;
			name: string;
			writable?: boolean;
			task_available?: boolean;
			runtime_ids?: string[];
		}[]
	>([]);
	const screenTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	);
	useEffect(() => {
		const abort = new AbortController();
		let socket: WebSocket | undefined;
		let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
		setConnection(null);
		const connectDeadline = setTimeout(() => {
			abort.abort();
			socket?.close();
			setStatus("连接超时，请重试");
		}, 8000);
		setStatus("正在连接…");
		receivedInventory(false);
		setRuntimes([]);
		setSessions([]);
		setScreen(null);
		void request<{ ticket: string; socket_url: string }>(
			`${prefix}/devices/${deviceId}/connection-tickets`,
			{ method: "POST", signal: abort.signal },
		)
			.then(({ ticket, socket_url }) => {
				if (abort.signal.aborted) return;
				socket = new WebSocket(socket_url, "sahayi-remote-v1");
				socket.onopen = () =>
					socket?.send(JSON.stringify({ type: "auth", version: 1, ticket }));
				socket.onmessage = ({ data }) => {
					if (abort.signal.aborted || typeof data !== "string") return;
					try {
						const event = JSON.parse(data);
						if (
							event.type === "file_result" &&
							pendingReply.current &&
							event.request_id === pendingReply.current.id
						) {
							clearTimeout(pendingReply.current.timer);
							const sessionId = pendingReply.current.sessionId;
							pendingReply.current = null;
							if (!event.error)
								setReplyDrafts((old) => ({ ...old, [sessionId]: "" }));
							setReplyStatus(
								event.error === "delivery_unknown"
									? "送达状态未知，请先查看终端"
									: event.error
										? "当前会话无法接收消息"
										: "消息已发送",
							);
						}
						if (
							event.type === "ready" &&
							event.device_id === deviceId &&
							socket
						) {
							clearTimeout(connectDeadline);
							channel.current = socket;
							setConnection(socket);
							socket.send(JSON.stringify({ type: "refresh_inventory" }));
						}
						if (
							event.type === "session_screen" &&
							typeof event.text === "string"
						) {
							setScreen((current) =>
								current && current.id === event.session_id
									? {
											id: current.id,
											replyAvailable: event.reply_available === true,
											text: event.available
												? event.text || "当前终端没有输出"
												: "会话已结束、移出授权目录，或暂不可读取",
										}
									: current,
							);
						}
						if (
							event.type === "presence" &&
							typeof event.online === "boolean"
						) {
							setStatus(
								event.online
									? "设备在线"
									: "设备离线，请在设备上运行 sahayi-node serve",
							);
							setConnection(event.online ? (socket ?? null) : null);
							if (!event.online) {
								setRuntimes([]);
								setSessions([]);
								setScreen(null);
							}
						}
						if (event.type === "inventory" && Array.isArray(event.runtimes)) {
							setStatus("设备在线");
							receivedInventory(true);
							setRuntimes(event.runtimes);
							setSessions(Array.isArray(event.sessions) ? event.sessions : []);
							setWorkspaces(
								Array.isArray(event.workspaces) ? event.workspaces : [],
							);
						}
					} catch {
						setStatus("无法读取设备状态");
					}
				};
				socket.onclose = ({ code }) => {
					clearTimeout(connectDeadline);
					if (abort.signal.aborted) return;
					const wasConnected = channel.current === socket;
					channel.current = null;
					setConnection(null);
					setStatus("连接已断开");
					if (wasConnected && code !== 1008 && reconnectCount.current < 3) {
						const delay = 1000 * 2 ** reconnectCount.current++;
						setStatus("连接已断开，正在重连…");
						reconnectTimer = setTimeout(
							() => retry((value) => value + 1),
							delay,
						);
					}
				};
			})
			.catch((error: unknown) => {
				clearTimeout(connectDeadline);
				if (!abort.signal.aborted)
					setStatus(error instanceof Error ? error.message : "连接失败");
			});
		return () => {
			abort.abort();
			clearTimeout(connectDeadline);
			clearTimeout(reconnectTimer);
			clearTimeout(screenTimeout.current);
			clearTimeout(pendingReply.current?.timer);
			pendingReply.current = null;
			channel.current = null;
			socket?.close();
		};
	}, [deviceId, attempt]);
	const canResume =
		target &&
		workspaces.some(
			(w) =>
				w.id === target.workspace_id &&
				w.runtime_ids?.includes(target.runtime_id),
		) &&
		runtimes.some(
			(r) =>
				r.id === target.runtime_id &&
				r.status === "available" &&
				r.capabilities?.includes("chat"),
		) &&
		sessions.some(
			(s) =>
				s.session_id === target.session_id &&
				s.workspace_id === target.workspace_id &&
				s.runtime_id === target.runtime_id,
		);
	const terminals = sessions.filter((session) =>
		runtimes.some(
			(r) => r.id === session.runtime_id && r.driver === "herdr-core",
		),
	);
	return (
		<VStack align="stretch" mt={3} gap={2}>
			<HStack justify="space-between">
				<Text role="status">{status}</Text>
				<Button
					size="sm"
					variant="outline"
					onClick={() => {
						reconnectCount.current = 0;
						retry((value) => value + 1);
					}}
				>
					重新连接
				</Button>
			</HStack>
			{target && hasInventory && connection && !canResume && (
				<Text role="alert">无法恢复：工作区、运行时或对话已失效。</Text>
			)}
			{workspaces.map((workspace) => (
				<Box key={workspace.id}>
					<Heading size="md" mt={3} mb={2}>
						{workspace.name}
					</Heading>
					<WorkspaceConfig deviceId={deviceId} workspaceId={workspace.id} />
					<RemoteFiles
						resumeChat={target?.workspace_id === workspace.id}
						socket={connection}
						workspaceId={workspace.id}
						writable={workspace.writable}
						taskAvailable={workspace.task_available}
						conversation={
							<RemoteConversations
								resumeId={
									canResume && target?.workspace_id === workspace.id
										? target.session_id
										: undefined
								}
								onOpened={(runtime, session) =>
									onOpened(workspace.id, runtime, session)
								}
								socket={connection}
								workspaceId={workspace.id}
								sessions={sessions}
								runtimes={runtimes.filter((runtime) =>
									workspace.runtime_ids?.includes(runtime.id),
								)}
							/>
						}
					/>
				</Box>
			))}
			{terminals.length > 0 && (
				<Box borderTopWidth="1px" pt={3}>
					<Heading size="sm" mb={2}>
						Herdr 会话
					</Heading>
					{terminals.map((session) => (
						<HStack key={session.session_id} justify="space-between" gap={3}>
							<Button
								variant="ghost"
								whiteSpace="normal"
								onClick={() => {
									if (channel.current?.readyState !== WebSocket.OPEN) return;
									setScreen({ id: session.session_id, text: "正在读取终端…" });
									clearTimeout(screenTimeout.current);
									screenTimeout.current = setTimeout(
										() =>
											setScreen((current) =>
												current?.id === session.session_id &&
												current.text === "正在读取终端…"
													? { ...current, text: "读取超时，点按会话重试" }
													: current,
											),
										10000,
									);
									channel.current.send(
										JSON.stringify({
											type: "resume",
											session_id: session.session_id,
											after: 0,
										}),
									);
								}}
							>
								{workspaces.find(
									(workspace) => workspace.id === session.workspace_id,
								)?.name ?? "工作区"}{" "}
								/ {session.title}
							</Button>
							<Badge>
								{(
									{
										idle: "空闲",
										running: "运行中",
										waiting_for_user: "等待操作",
										exited: "已结束",
										unavailable: "状态未知",
									} as Record<string, string>
								)[session.state] ?? "状态未知"}
							</Badge>
						</HStack>
					))}
				</Box>
			)}
			{screen && (
				<Box
					as="pre"
					aria-label="终端快照"
					overflow="auto"
					maxH="24rem"
					p={3}
					borderWidth="1px"
					rounded="md"
					whiteSpace="pre-wrap"
					overflowWrap="anywhere"
				>
					{screen.text}
				</Box>
			)}
			{screen?.replyAvailable && (
				<HStack flexWrap="wrap">
					<Input
						aria-label="给当前 Agent 的消息"
						value={replyText}
						disabled={!!pendingReply.current}
						maxLength={2048}
						onChange={(event) =>
							setReplyDrafts({
								...replyDrafts,
								[screen.id]: event.target.value,
							})
						}
					/>
					<Button
						disabled={
							!connection || !replyText.trim() || !!pendingReply.current
						}
						onClick={() => {
							const session = sessions.find(
								(item) => item.session_id === screen.id,
							);
							if (
								!session ||
								connection?.readyState !== WebSocket.OPEN ||
								pendingReply.current
							)
								return;
							const text = replyText.trim();
							if (new TextEncoder().encode(text).length > 2048) {
								setReplyStatus("消息最多 2048 字节");
								return;
							}
							const id = crypto.randomUUID();
							connection.send(
								JSON.stringify({
									type: "session_reply",
									request_id: id,
									session_id: session.session_id,
									workspace_id: session.workspace_id,
									path: ".",
									text,
								}),
							);
							pendingReply.current = {
								id,
								sessionId: session.session_id,
								timer: setTimeout(() => {
									pendingReply.current = null;
									setReplyStatus("送达状态未知，请先查看终端");
								}, 10000),
							};
							setReplyStatus("正在发送…");
						}}
					>
						发送消息
					</Button>
				</HStack>
			)}
			{replyStatus && <Text role="status">{replyStatus}</Text>}
			{runtimes.map((runtime) => (
				<HStack key={runtime.id} justify="space-between">
					<Text>{runtime.driver}</Text>
					<Badge>
						{runtime.status === "missing"
							? "未安装"
							: runtime.status === "available"
								? "可用"
								: runtime.status === "login_required"
									? "需要登录"
									: "暂不可用"}
					</Badge>
				</HStack>
			))}
		</VStack>
	);
}
