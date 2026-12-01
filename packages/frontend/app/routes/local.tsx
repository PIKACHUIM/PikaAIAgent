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
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toaster } from "~/components/ui/toaster";
import {
	isTauri,
	localAgent,
	parentPath,
	type LocalCommandResult,
} from "~/lib/local-agent";

export default function LocalWorkspace() {
	const tauri = isTauri();
	const qc = useQueryClient();
	const [path, setPath] = useState("");
	const [activeFile, setActiveFile] = useState<string | null>(null);
	const [fileContent, setFileContent] = useState("");
	const [newFile, setNewFile] = useState("");
	const [program, setProgram] = useState("");
	const [args, setArgs] = useState("");
	const [result, setResult] = useState<LocalCommandResult | null>(null);
	const [shellCommand, setShellCommand] = useState("");
	const [shellResult, setShellResult] = useState<LocalCommandResult | null>(null);
	const [worktreeName, setWorktreeName] = useState("");

	const { data: root } = useQuery({
		queryKey: ["local-root"],
		queryFn: localAgent.root,
		enabled: tauri,
	});
	const { data: entries, isLoading } = useQuery({
		queryKey: ["local", path],
		queryFn: () => localAgent.list(path),
		enabled: tauri,
	});

	const openFile = useMutation({
		mutationFn: (file: string) => localAgent.read(file),
		onSuccess: (content, file) => {
			setActiveFile(file);
			setFileContent(content);
		},
		onError: (err: Error) => toaster.error({ title: "打开失败", description: err.message }),
	});

	const saveFile = useMutation({
		mutationFn: () => localAgent.write(activeFile ?? "", fileContent),
		onSuccess: () => {
			toaster.success({ title: "已保存", description: activeFile ?? "" });
			qc.invalidateQueries({ queryKey: ["local"] });
		},
		onError: (err: Error) => toaster.error({ title: "保存失败", description: err.message }),
	});

	const createFile = useMutation({
		mutationFn: () => localAgent.write(newFile.trim(), ""),
		onSuccess: () => {
			toaster.success({ title: "已创建", description: newFile.trim() });
			setNewFile("");
			qc.invalidateQueries({ queryKey: ["local"] });
		},
		onError: (err: Error) => toaster.error({ title: "创建失败", description: err.message }),
	});

	const runShell = useMutation({
		mutationFn: () => localAgent.shell(shellCommand.trim(), path),
		onSuccess: (res) => {
			setShellResult(res);
			qc.invalidateQueries({ queryKey: ["local"] });
		},
		onError: (err: Error) => toaster.error({ title: "执行失败", description: err.message }),
	});

	const createWorktree = useMutation({
		mutationFn: () => localAgent.worktree(worktreeName.trim()),
		onSuccess: (relative) => {
			toaster.success({ title: "已创建隔离 worktree", description: relative });
			setWorktreeName("");
			setPath(relative);
			qc.invalidateQueries({ queryKey: ["local"] });
		},
		onError: (err: Error) => toaster.error({ title: "创建失败", description: err.message }),
	});

	const runCommand = useMutation({
		mutationFn: () =>
			localAgent.run(
				program.trim(),
				args.trim() ? args.trim().split(/\s+/) : [],
				path,
			),
		onSuccess: (res) => setResult(res),
		onError: (err: Error) => toaster.error({ title: "执行失败", description: err.message }),
	});

	if (!tauri) {
		return (
			<VStack align="stretch" gap={4} p={{ base: 4, md: 8 }} maxW="3xl" mx="auto">
				<Heading size="lg">本地工作区</Heading>
				<Box borderWidth={1} rounded="2xl" p={4}>
					<Text fontSize="sm">
						本地文件与命令执行仅在桌面客户端（Windows / macOS / Linux）可用。当前运行在浏览器中。
					</Text>
					<Text fontSize="xs" color="fg.muted" mt={2}>
						桌面端使用 `pnpm tauri dev` 或安装打包后的 Pika AI 客户端。
					</Text>
				</Box>
				<Link to="/">
					<Button size="sm" variant="ghost" alignSelf="start">
						返回对话
					</Button>
				</Link>
			</VStack>
		);
	}

	return (
		<VStack align="stretch" gap={4} p={{ base: 4, md: 8 }} maxW="6xl" mx="auto">
			<HStack justify="space-between" flexWrap="wrap" gap={2}>
				<Heading size="lg">本地工作区</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						返回对话
					</Button>
				</Link>
			</HStack>
			<Text fontSize="xs" color="fg.muted" wordBreak="break-all">
				根目录：{root ?? "加载中…"}
			</Text>

			<HStack align="start" gap={4} flexWrap={{ base: "wrap", lg: "nowrap" }}>
				<Box borderWidth={1} rounded="2xl" p={4} w={{ base: "full", lg: "360px" }}>
					<HStack justify="space-between" mb={2}>
						<Text fontWeight="semibold">文件</Text>
						<HStack gap={1}>
							<Button
								size="xs"
								variant="ghost"
								disabled={!path}
								onClick={() => setPath(parentPath(path))}
							>
								上级
							</Button>
							<Button
								size="xs"
								variant="ghost"
								onClick={() => qc.invalidateQueries({ queryKey: ["local"] })}
							>
								刷新
							</Button>
						</HStack>
					</HStack>
					<Text fontSize="xs" color="fg.muted" mb={2} wordBreak="break-all">
						/{path}
					</Text>
					{isLoading ? (
						<Spinner size="sm" />
					) : (
						<VStack align="stretch" gap={1} maxH="420px" overflowY="auto">
							{(entries ?? []).map((entry) => (
								<HStack key={entry.path} justify="space-between">
									<Button
										size="xs"
										variant="ghost"
										justifyContent="start"
										flex="1"
										onClick={() =>
											entry.is_dir
												? setPath(entry.path)
												: openFile.mutate(entry.path)
										}
									>
										<Text fontSize="sm" truncate>
											{entry.is_dir ? "📁" : "📄"} {entry.name}
										</Text>
									</Button>
									{!entry.is_dir && (
										<Text fontSize="xs" color="fg.muted">
											{entry.size} B
										</Text>
									)}
								</HStack>
							))}
							{!entries?.length && (
								<Text fontSize="sm" color="fg.muted">
									空目录
								</Text>
							)}
						</VStack>
					)}
					<HStack mt={3}>
						<Input
							size="sm"
							placeholder="新建文件，如 notes/todo.md"
							value={newFile}
							onChange={(e) => setNewFile(e.target.value)}
						/>
						<Button
							size="sm"
							disabled={!newFile.trim() || createFile.isPending}
							onClick={() => createFile.mutate()}
						>
							新建
						</Button>
					</HStack>
				</Box>

				<Box borderWidth={1} rounded="2xl" p={4} flex="1" minW="0">
					<HStack justify="space-between" mb={2}>
						<Text fontWeight="semibold" fontSize="sm" wordBreak="break-all">
							{activeFile ? `编辑：${activeFile}` : "选择一个文件"}
						</Text>
						<Button
							size="xs"
							disabled={!activeFile || saveFile.isPending}
							onClick={() => saveFile.mutate()}
						>
							保存
						</Button>
					</HStack>
					<Textarea
						size="sm"
						rows={14}
						fontFamily="mono"
						value={fileContent}
						placeholder={activeFile ? "" : "从左侧打开文件后可编辑"}
						disabled={!activeFile}
						onChange={(e) => setFileContent(e.target.value)}
					/>
				</Box>
			</HStack>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<HStack justify="space-between" mb={2}>
					<Text fontWeight="semibold">执行命令</Text>
					<Badge colorPalette="orange">仅限当前工作目录</Badge>
				</HStack>
				<Text fontSize="xs" color="fg.muted" mb={2}>
					只接受 PATH 中的命令名，参数按空格拆分；不支持 shell 管道与重定向。
				</Text>
				<HStack flexWrap="wrap">
					<Input
						size="sm"
						w="160px"
						placeholder="命令，如 git"
						value={program}
						onChange={(e) => setProgram(e.target.value)}
					/>
					<Input
						size="sm"
						flex="1"
						minW="200px"
						placeholder="参数，如 status --short"
						value={args}
						onChange={(e) => setArgs(e.target.value)}
					/>
					<Button
						size="sm"
						disabled={!program.trim() || runCommand.isPending}
						onClick={() => runCommand.mutate()}
					>
						运行
					</Button>
				</HStack>
				{result && (
					<Box mt={3}>
						<Text fontSize="xs" color="fg.muted" mb={1}>
							exit {result.code}
						</Text>
						<Code
							display="block"
							whiteSpace="pre-wrap"
							p={2}
							rounded="md"
							fontSize="xs"
							maxH="300px"
							overflowY="auto"
						>
							{result.stdout || result.stderr || "(无输出)"}
						</Code>
					</Box>
				)}
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<HStack justify="space-between" mb={2}>
					<Text fontWeight="semibold">Shell 命令</Text>
					<Badge colorPalette="red">支持管道与重定向</Badge>
				</HStack>
				<Text fontSize="xs" color="fg.muted" mb={2}>
					通过系统 shell 执行，工作目录限制在当前工作区；请只运行你信任的命令。
				</Text>
				<HStack>
					<Input
						size="sm"
						flex="1"
						placeholder="如 git init && git status --short | head"
						value={shellCommand}
						onChange={(e) => setShellCommand(e.target.value)}
					/>
					<Button
						size="sm"
						disabled={!shellCommand.trim() || runShell.isPending}
						onClick={() => runShell.mutate()}
					>
						运行
					</Button>
				</HStack>
				{shellResult && (
					<Box mt={3}>
						<Text fontSize="xs" color="fg.muted" mb={1}>
							exit {shellResult.code}
						</Text>
						<Code
							display="block"
							whiteSpace="pre-wrap"
							p={2}
							rounded="md"
							fontSize="xs"
							maxH="300px"
							overflowY="auto"
						>
							{shellResult.stdout || shellResult.stderr || "(无输出)"}
						</Code>
					</Box>
				)}
				<HStack mt={4} flexWrap="wrap">
					<Text fontSize="sm">隔离 Worktree</Text>
					<Input
						size="sm"
						w="200px"
						placeholder="任务名，如 agent-task-1"
						value={worktreeName}
						onChange={(e) => setWorktreeName(e.target.value)}
					/>
					<Button
						size="sm"
						variant="outline"
						disabled={!worktreeName.trim() || createWorktree.isPending}
						onClick={() => createWorktree.mutate()}
					>
						创建
					</Button>
					<Text fontSize="xs" color="fg.muted">
						根目录需先执行 git init；每个任务在 .worktrees/ 下独立检出。
					</Text>
				</HStack>
			</Box>
		</VStack>
	);
}
