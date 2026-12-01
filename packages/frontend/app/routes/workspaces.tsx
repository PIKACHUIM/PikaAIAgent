import { useRef, useState } from "react";
import {
	Badge,
	Box,
	Button,
	Heading,
	HStack,
	Input,
	Text,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "~/client";
import { useAuthStore } from "~/stores/auth";
import { toaster } from "~/components/ui/toaster";

function formatSize(size: number): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export default function Workspaces() {
	const user = useAuthStore((s) => s.user);
	const qc = useQueryClient();
	const [name, setName] = useState("");
	const [selected, setSelected] = useState<string | null>(null);
	const [gitUrl, setGitUrl] = useState("");
	const [branch, setBranch] = useState("main");
	const [prefix, setPrefix] = useState("");
	const fileRef = useRef<HTMLInputElement>(null);
	const zipRef = useRef<HTMLInputElement>(null);

	const { data, isLoading } = useQuery({
		queryKey: ["workspaces"],
		queryFn: api.workspaces.list,
	});
	const { data: detail } = useQuery({
		queryKey: ["workspace", selected],
		queryFn: () => api.workspaces.detail(selected!),
		enabled: Boolean(selected),
	});

	const create = useMutation({
		mutationFn: () => api.workspaces.create({ name }),
		onSuccess: (res) => {
			setName("");
			setSelected(res.workspace.id);
			qc.invalidateQueries({ queryKey: ["workspaces"] });
		},
		onError: (e: Error) => toaster.error({ title: "创建失败", description: e.message }),
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.workspaces.remove(id),
		onSuccess: () => {
			setSelected(null);
			qc.invalidateQueries({ queryKey: ["workspaces"] });
		},
	});
	const refresh = () => {
		qc.invalidateQueries({ queryKey: ["workspaces"] });
		qc.invalidateQueries({ queryKey: ["workspace", selected] });
	};
	const upload = useMutation({
		mutationFn: (files: File[]) => api.workspaces.upload(selected!, files, prefix),
		onSuccess: (res) => {
			toaster.success({ title: `已上传 ${res.count} 个文件` });
			refresh();
		},
		onError: (e: Error) => toaster.error({ title: "上传失败", description: e.message }),
	});
	const importZip = useMutation({
		mutationFn: (file: File) => api.workspaces.importZip(selected!, file, prefix),
		onSuccess: (res) => {
			toaster.success({ title: `已导入 ${res.count} 个文件` });
			refresh();
		},
		onError: (e: Error) => toaster.error({ title: "导入失败", description: e.message }),
	});
	const importGit = useMutation({
		mutationFn: () => api.workspaces.importGit(selected!, gitUrl, branch),
		onSuccess: (res) => {
			toaster.success({ title: `已导入 ${res.count} 个文件（${res.branch}）` });
			setGitUrl("");
			refresh();
		},
		onError: (e: Error) => toaster.error({ title: "导入失败", description: e.message }),
	});
	const removeFile = useMutation({
		mutationFn: (path: string) => api.workspaces.removeFile(selected!, path),
		onSuccess: () => refresh(),
	});

	async function download(path: string) {
		try {
			const blob = await api.workspaces.download(selected!, path);
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = path.split("/").pop() ?? "file";
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			toaster.error({
				title: "下载失败",
				description: err instanceof Error ? err.message : String(err),
			});
		}
	}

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
				<Heading size="lg">工作空间</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						返回对话
					</Button>
				</Link>
			</HStack>

			<HStack>
				<Input
					size="sm"
					placeholder="新建工作空间名称"
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<Button size="sm" disabled={!name.trim()} onClick={() => create.mutate()}>
					创建
				</Button>
			</HStack>

			{isLoading && <Text fontSize="sm">加载中…</Text>}
			<HStack wrap="wrap" gap={2}>
				{(data?.workspaces ?? []).map((w) => (
					<Button
						key={w.id}
						size="sm"
						variant={selected === w.id ? "solid" : "outline"}
						onClick={() => setSelected(w.id)}
					>
						{w.name}
					</Button>
				))}
				{(data?.workspaces ?? []).length === 0 && (
					<Text fontSize="sm" color="fg.muted">
						还没有工作空间
					</Text>
				)}
			</HStack>

			{selected && detail && (
				<Box borderWidth={1} rounded="2xl" p={4}>
					<HStack justify="space-between" mb={3} wrap="wrap">
						<VStack align="start" gap={0}>
							<Heading size="sm">{detail.workspace.name}</Heading>
							<Text fontSize="xs" color="fg.muted">
								{detail.files.length} 个文件 · 更新于{" "}
								{detail.workspace.updated_at.slice(0, 19).replace("T", " ")}
							</Text>
						</VStack>
						<Button
							size="xs"
							variant="ghost"
							colorPalette="red"
							onClick={() => remove.mutate(selected)}
						>
							删除工作空间
						</Button>
					</HStack>

					<VStack align="stretch" gap={2} mb={4}>
						<HStack wrap="wrap">
							<Input
								size="sm"
								placeholder="目标目录（可选），如 src"
								value={prefix}
								onChange={(e) => setPrefix(e.target.value)}
								maxW="220px"
							/>
							<input
								ref={fileRef}
								type="file"
								multiple
								hidden
								onChange={(e) => {
									const files = Array.from(e.target.files ?? []);
									if (files.length) upload.mutate(files);
									e.target.value = "";
								}}
							/>
							<Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
								上传文件
							</Button>
							<input
								ref={zipRef}
								type="file"
								accept=".zip"
								hidden
								onChange={(e) => {
									const f = e.target.files?.[0];
									if (f) importZip.mutate(f);
									e.target.value = "";
								}}
							/>
							<Button size="sm" variant="outline" onClick={() => zipRef.current?.click()}>
								导入 ZIP
							</Button>
						</HStack>
						<HStack>
							<Input
								size="sm"
								placeholder="GitHub 仓库地址，如 https://github.com/user/repo"
								value={gitUrl}
								onChange={(e) => setGitUrl(e.target.value)}
							/>
							<Input
								size="sm"
								placeholder="分支"
								value={branch}
								onChange={(e) => setBranch(e.target.value)}
								maxW="120px"
							/>
							<Button
								size="sm"
								disabled={!gitUrl.trim() || importGit.isPending}
								onClick={() => importGit.mutate()}
							>
								{importGit.isPending ? "导入中…" : "从 Git 导入"}
							</Button>
						</HStack>
					</VStack>

					<VStack align="stretch" gap={1}>
						{detail.files.map((f) => (
							<HStack key={f.id} justify="space-between" borderBottomWidth={1} py={1}>
								<HStack minW={0}>
									<Text fontSize="sm" truncate title={f.path}>
										{f.path}
									</Text>
									<Badge>{formatSize(f.size)}</Badge>
								</HStack>
								<HStack>
									<Button size="xs" variant="ghost" onClick={() => download(f.path)}>
										下载
									</Button>
									<Button
										size="xs"
										variant="ghost"
										colorPalette="red"
										onClick={() => removeFile.mutate(f.path)}
									>
										删除
									</Button>
								</HStack>
							</HStack>
						))}
						{detail.files.length === 0 && (
							<Text fontSize="sm" color="fg.muted">
								空工作空间，上传文件或导入仓库开始
							</Text>
						)}
					</VStack>
				</Box>
			)}
		</VStack>
	);
}
