import {
	Button,
	Heading,
	HStack,
	Text,
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import "./remote-workbench.css";

type Entry = { name: string; directory: boolean };
type Result = {
	request_id: string;
	entries?: Entry[];
	text?: string;
	revision?: string;
	error?: string;
	limited?: boolean;
	exit_code?: number;
};

export function RemoteFiles({
	socket,
	workspaceId,
	writable = false,
	taskAvailable = false,
	conversation,
	resumeChat = false,
}: {
	resumeChat?: boolean;
	conversation: React.ReactNode;
	socket: WebSocket | null;
	workspaceId: string;
	writable?: boolean;
	taskAvailable?: boolean;
}) {
	const [panel, setPanel] = useState(resumeChat ? "chat" : "files");
	const [taskOutput, setTaskOutput] = useState<string | null>(null);
	const [directory, setDirectory] = useState(".");
	const [entries, setEntries] = useState<Entry[]>([]);
	const [file, setFile] = useState<{
		path: string;
		revision: string;
		original: string;
		text: string;
	} | null>(null);
	const [status, setStatus] = useState("");
	const [busy, setBusy] = useState(false);
	const pending = useRef<{
		timer: ReturnType<typeof setTimeout>;
		receive: (event: MessageEvent) => void;
	} | null>(null);
	const dirty = file !== null && file.text !== file.original;

	function send(
		type: "file_list" | "file_read" | "file_write" | "task_run",
		path: string,
	) {
		if (pending.current || !socket || socket.readyState !== WebSocket.OPEN) {
			setStatus("当前无法发送请求");
			return;
		}
		const id = crypto.randomUUID();
		setBusy(true);
		if (type === "task_run") setTaskOutput(null);
		setStatus(type === "task_run" ? "正在运行设备预设任务…" : "");
		const receive = ({ data }: MessageEvent) => {
			if (typeof data !== "string") return;
			let result: Result;
			try {
				result = JSON.parse(data) as Result;
			} catch {
				return;
			}
			if (result.request_id !== id) return;
			cleanup();
			if (result.error) {
				setStatus(
					result.error === "conflict"
						? "设备上的文件已变更。请保留草稿，再重新读取文件。"
						: result.error === "busy"
							? "设备已有任务在运行"
							: result.error === "read_only"
								? "此工作区仅允许远程读取"
								: type === "task_run"
									? "设备无法运行预设任务"
									: "设备无法访问此文件或目录",
				);
				return;
			}
			if (type === "task_run" && typeof result.exit_code === "number") {
				setTaskOutput(result.text || "任务没有输出");
				setStatus(
					`${result.exit_code === 0 ? "任务完成" : `任务退出码 ${result.exit_code}`}${result.limited ? "，输出已截断" : ""}`,
				);
			} else if (type === "file_list" && Array.isArray(result.entries)) {
				setDirectory(path);
				setEntries(
					[...result.entries].sort(
						(a, b) =>
							Number(b.directory) - Number(a.directory) ||
							a.name.localeCompare(b.name),
					),
				);
				setStatus(result.limited ? "仅显示目录中的前 128 项" : "");
			} else if (
				type === "file_read" &&
				typeof result.text === "string" &&
				result.revision
			) {
				setPanel("editor");
				setFile({
					path,
					revision: result.revision,
					text: result.text,
					original: result.text,
				});
			} else if (type === "file_write" && result.revision && file) {
				setFile({ ...file, revision: result.revision, original: file.text });
				setStatus("已保存到设备");
			}
		};
		const cleanup = () => {
			clearTimeout(pending.current?.timer);
			pending.current = null;
			socket.removeEventListener("message", receive);
			setBusy(false);
		};
		const timer = setTimeout(
			() => {
				cleanup();
				setStatus(
					type === "task_run"
						? "未收到任务结果，请在设备上确认状态"
						: "请求超时，请重新读取确认设备状态",
				);
			},
			type === "task_run" ? 40000 : 8000,
		);
		pending.current = { timer, receive };
		socket.addEventListener("message", receive);
		try {
			socket.send(
				JSON.stringify({
					type,
					request_id: id,
					workspace_id: workspaceId,
					path,
					...(type === "file_write" && file
						? { text: file.text, revision: file.revision }
						: {}),
				}),
			);
		} catch {
			cleanup();
			setStatus("连接已断开");
		}
	}

	useEffect(() => {
		setBusy(false);
		return () => {
			const request = pending.current;
			if (request) {
				clearTimeout(request.timer);
				socket?.removeEventListener("message", request.receive);
				pending.current = null;
			}
		};
	}, [socket]);
	return (
		<VStack align="stretch" borderWidth="1px" rounded="md" p={3} gap={2}>
			{!socket && (
				<Text role="status" fontSize="sm">
					设备未连接，当前编辑内容仍保留在此页面。
				</Text>
			)}
			<nav className="remote-panel-switch" aria-label="工作台视图">
				{Object.entries({ files: "文件", editor: "编辑器", chat: "对话" }).map(
					([key, label]) => (
						<Button
							key={key}
							size="sm"
							variant={panel === key ? "solid" : "ghost"}
							aria-pressed={panel === key}
							onClick={() => setPanel(key)}
						>
							{label}
						</Button>
					),
				)}
			</nav>
			<div className="remote-grid" data-panel={panel}>
				<section className="remote-files-pane">
					<HStack justify="space-between" flexWrap="wrap">
						<Heading size="sm">工作区文件</Heading>
						<Button
							size="sm"
							disabled={busy}
							onClick={() => send("file_list", directory)}
						>
							读取目录
						</Button>
					</HStack>
					{taskAvailable && (
						<Button
							size="sm"
							variant="outline"
							disabled={busy || dirty}
							onClick={() => send("task_run", ".")}
						>
							运行设备预设任务
						</Button>
					)}
					{taskOutput && (
						<Text
							as="pre"
							whiteSpace="pre-wrap"
							overflowWrap="anywhere"
							maxH="16rem"
							overflow="auto"
							fontFamily="mono"
						>
							{taskOutput}
						</Text>
					)}
					<Text fontSize="sm">{directory}</Text>
					{directory !== "." && (
						<Button
							size="sm"
							disabled={busy}
							onClick={() =>
								send(
									"file_list",
									directory.split("/").slice(0, -1).join("/") || ".",
								)
							}
						>
							上一级
						</Button>
					)}
					<VStack align="stretch" maxH="12rem" overflow="auto">
						{entries.map((entry) => (
							<Button
								key={entry.name}
								justifyContent="start"
								size="sm"
								variant="ghost"
								disabled={busy || (dirty && !entry.directory)}
								onClick={() =>
									send(
										entry.directory ? "file_list" : "file_read",
										directory === "."
											? entry.name
											: `${directory}/${entry.name}`,
									)
								}
							>
								{entry.directory ? "目录 / " : ""}
								{entry.name}
							</Button>
						))}
					</VStack>
				</section>
				<section className="remote-editor-pane">
					<Heading size="sm">编辑器</Heading>
					{!file && (
						<Text fontSize="sm" color="fg.muted">
							从目录打开一个文件。
						</Text>
					)}
					{file && (
						<>
							<Text fontSize="sm">
								{file.path}
								{!writable ? " · 只读" : dirty ? " · 未保存" : ""}
							</Text>
							<Textarea
								aria-label="远程文件内容"
								fontFamily="mono"
								minH="10rem"
								value={file.text}
								readOnly={!writable}
								disabled={busy}
								onChange={(event) =>
									setFile({ ...file, text: event.target.value })
								}
							/>
							<HStack>
								<Button
									size="sm"
									disabled={
										busy ||
										!writable ||
										!dirty ||
										new TextEncoder().encode(file.text).length > 8192
									}
									onClick={() => send("file_write", file.path)}
								>
									保存
								</Button>
								<Button
									size="sm"
									variant="outline"
									disabled={busy || !dirty}
									onClick={() => setFile({ ...file, text: file.original })}
								>
									放弃编辑
								</Button>
							</HStack>
							{/\.html?$/i.test(file.path) && (
								<details key={file.path}>
									<summary>静态 HTML 预览</summary>
									<iframe
										title="静态 HTML 预览"
										loading="lazy"
										sandbox=""
										referrerPolicy="no-referrer"
										style={{
											width: "100%",
											height: 360,
											border: 0,
											background: "white",
										}}
										srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width, initial-scale=1">${file.text}`}
									/>
								</details>
							)}
						</>
					)}
				</section>
				<section className="remote-chat-pane">{conversation}</section>
			</div>
			{status && (
				<Text role="status" fontSize="sm">
					{status}
				</Text>
			)}
		</VStack>
	);
}
