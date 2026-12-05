import {
	Button,
	Heading,
	HStack,
	Text,
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";

export type Runtime = {
	id: string;
	driver: string;
	status: string;
	capabilities?: string[];
};
export type RemoteSession = {
	session_id: string;
	runtime_id: string;
	workspace_id: string;
	title: string;
	state: string;
};
type Message = { role: string; text: string };
type Thread = {
	messages?: Message[];
	draft?: string;
	state?: string;
	notice?: string;
	sending?: boolean;
};
type Action =
	| "session_create"
	| "session_history"
	| "session_message"
	| "session_stop";
type Result = {
	type: string;
	request_id: string;
	session_id?: string;
	messages?: Message[];
	state?: string;
	error?: string;
};

export function RemoteConversations({
	socket,
	workspaceId,
	sessions,
	runtimes,
	resumeId,
	onOpened,
}: {
	resumeId?: string;
	onOpened: (runtimeId: string, sessionId: string) => Promise<void>;
	socket: WebSocket | null;
	workspaceId: string;
	sessions: RemoteSession[];
	runtimes: Runtime[];
}) {
	const [chosenRuntime, chooseRuntime] = useState("");
	const [selected, select] = useState("");
	const [threads, setThreads] = useState<Record<string, Thread>>({});
	const [created, setCreated] = useState<RemoteSession[]>([]);
	const [creating, setCreating] = useState(false);
	const [notice, setNotice] = useState("");
	const pending = useRef(
		new Map<
			string,
			{
				timer: ReturnType<typeof setTimeout>;
				receive: (result: Result) => void;
			}
		>(),
	);
	const available = runtimes.filter(
		(r) => r.status === "available" && r.capabilities?.includes("chat"),
	);
	const runtime = available.find((r) => r.id === chosenRuntime) ?? available[0];
	const listed = sessions.filter(
		(s) =>
			s.workspace_id === workspaceId &&
			runtimes.some(
				(r) => r.id === s.runtime_id && r.capabilities?.includes("chat"),
			),
	);
	const options = [
		...listed,
		...created.filter(
			(s) => !listed.some((item) => item.session_id === s.session_id),
		),
	];
	const current = options.find((s) => s.session_id === selected);
	const thread = threads[selected] ?? {};
	const exited = (thread.state ?? current?.state) === "exited";
	function patch(id: string, update: Partial<Thread>) {
		setThreads((old) => ({ ...old, [id]: { ...old[id], ...update } }));
	}
	useEffect(() => {
		const requests = pending.current;
		const receive = ({ data }: MessageEvent) => {
			if (typeof data !== "string") return;
			let result: Result;
			try {
				result = JSON.parse(data);
			} catch {
				return;
			}
			if (result?.type !== "file_result") return;
			const request = requests.get(result.request_id);
			if (!request) return;
			clearTimeout(request.timer);
			requests.delete(result.request_id);
			request.receive(result);
		};
		socket?.addEventListener("message", receive);
		return () => {
			socket?.removeEventListener("message", receive);
			for (const [id, request] of requests) {
				clearTimeout(request.timer);
				request.receive({
					type: "file_result",
					request_id: id,
					error: "delivery_unknown",
				});
			}
			requests.clear();
		};
	}, [socket]);
	function send(action: Action, target?: RemoteSession) {
		if (!socket || socket.readyState !== WebSocket.OPEN) return;
		const sessionId = target?.session_id ?? "";
		const runtimeId = target?.runtime_id ?? runtime?.id;
		if (!runtimeId) return;
		const id = crypto.randomUUID();
		const text =
			action === "session_message"
				? threads[sessionId]?.draft?.trim()
				: undefined;
		if (
			action === "session_message" &&
			(!text || new TextEncoder().encode(text).length > 4096)
		) {
			patch(sessionId, { notice: "消息需要在 4096 字节以内" });
			return;
		}
		if (action === "session_create") {
			setCreating(true);
			setNotice("");
		}
		if (action === "session_message")
			patch(sessionId, { sending: true, notice: "等待设备回复…" });
		if (action === "session_history")
			patch(sessionId, { notice: "正在读取历史…" });
		const receive = (result: Result) => {
			if (action === "session_create") setCreating(false);
			if (
				result.error ||
				!result.session_id ||
				(sessionId && result.session_id !== sessionId) ||
				!["idle", "running", "exited"].includes(result.state ?? "") ||
				!Array.isArray(result.messages) ||
				!result.messages.every(
					(m) =>
						m &&
						["user", "assistant"].includes(m.role) &&
						typeof m.text === "string",
				)
			) {
				const errors: Record<string, string> = {
					busy: "设备忙，请稍后再试",
					stopped: "对话已停止",
					runtime_failed: "运行时未完成回复，请查看历史",
					delivery_unknown: "请求状态未知，请刷新历史确认",
					unavailable: "设备无法处理此对话",
				};
				const problem =
					errors[result.error ?? ""] ?? "请求失败，请检查设备状态";
				if (sessionId)
					patch(sessionId, {
						notice: problem,
						...(action === "session_message" ? { sending: false } : {}),
					});
				else setNotice(problem);
				return;
			}
			if (action === "session_create") {
				const newSession = {
					session_id: result.session_id,
					workspace_id: workspaceId,
					runtime_id: runtimeId,
					title: runtime?.driver ?? "新对话",
					state: result.state ?? "idle",
				};
				setCreated((old) => [...old, newSession]);
				select(result.session_id);
				if (socket.readyState === WebSocket.OPEN)
					socket.send(JSON.stringify({ type: "refresh_inventory" }));
			}
			if (action !== "session_stop")
				void onOpened(runtimeId, result.session_id).catch(() =>
					setNotice("账号最近记录未同步，可从本机继续"),
				);
			patch(result.session_id, {
				messages: Array.isArray(result.messages) ? result.messages : [],
				state: result.state,
				notice:
					action === "session_history" && resumeId === sessionId
						? "已恢复设备对话"
						: "",
				...(action === "session_message" ? { draft: "", sending: false } : {}),
			});
		};
		const fail = () => {
			pending.current.delete(id);
			receive({
				type: "file_result",
				request_id: id,
				error: "delivery_unknown",
			});
		};
		const timer = setTimeout(
			fail,
			action === "session_message" ? 130000 : 12000,
		);
		pending.current.set(id, { timer, receive });
		try {
			socket.send(
				JSON.stringify({
					type: action,
					request_id: id,
					workspace_id: workspaceId,
					runtime_id: runtimeId,
					session_id: sessionId || undefined,
					text,
				}),
			);
		} catch {
			clearTimeout(timer);
			fail();
		}
	}
	const resumedSocket = useRef<WebSocket | null>(null);
	useEffect(() => {
		const target = listed.find((s) => s.session_id === resumeId);
		if (!target || !socket || resumedSocket.current === socket) return;
		resumedSocket.current = socket;
		select(target.session_id);
		send("session_history", target);
	}, [socket, resumeId, listed]);
	return (
		<>
			<Heading size="sm">运行时对话</Heading>
			{available.length > 0 ? (
				<>
					<select
						className="remote-chat-select"
						aria-label="运行时"
						value={runtime?.id}
						onChange={(e) => chooseRuntime(e.target.value)}
					>
						{available.map((r) => (
							<option key={r.id} value={r.id}>
								{r.driver}
							</option>
						))}
					</select>
					<Button
						size="sm"
						disabled={!socket || creating}
						onClick={() => send("session_create")}
					>
						{creating ? "正在创建…" : "新建对话"}
					</Button>
				</>
			) : (
				<Text fontSize="sm" color="fg.muted">
					在设备启动命令中添加 --allow-runtime 以授权对话运行时。
				</Text>
			)}
			{notice && <Text role="status">{notice}</Text>}
			{options.length > 0 && (
				<select
					className="remote-chat-select"
					aria-label="切换对话"
					value={selected}
					onChange={(e) => {
						select(e.target.value);
						const s = options.find((o) => o.session_id === e.target.value);
						if (s) send("session_history", s);
					}}
				>
					<option value="">选择对话</option>
					{options.map((s) => (
						<option key={s.session_id} value={s.session_id}>
							{s.title} · {s.session_id.slice(0, 6)}
						</option>
					))}
				</select>
			)}
			{current && (
				<>
					<VStack
						role="log"
						aria-label="对话历史"
						align="stretch"
						maxH="20rem"
						overflow="auto"
					>
						{thread.messages?.map((m, i) => (
							<div key={`${i}-${m.role}`}>
								<Text fontSize="xs" color="fg.muted">
									{m.role === "user" ? "你" : "助手"}
								</Text>
								<Text whiteSpace="pre-wrap">{m.text}</Text>
							</div>
						))}
					</VStack>
					{!exited && (
						<Textarea
							aria-label="对话草稿"
							placeholder="给助手发消息"
							value={thread.draft ?? ""}
							disabled={thread.sending}
							onChange={(e) => patch(selected, { draft: e.target.value })}
						/>
					)}
					<HStack flexWrap="wrap">
						<Button
							size="sm"
							disabled={
								!socket || exited || thread.sending || !thread.draft?.trim()
							}
							onClick={() => send("session_message", current)}
						>
							发送
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={!socket}
							onClick={() => send("session_history", current)}
						>
							刷新历史
						</Button>
						<Button
							size="sm"
							variant="ghost"
							disabled={!socket || exited}
							onClick={() => send("session_stop", current)}
						>
							停止对话
						</Button>
					</HStack>
					<Text role="status" fontSize="sm">
						{thread.notice || (exited ? "对话已结束" : "")}
					</Text>
				</>
			)}
		</>
	);
}
