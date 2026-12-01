import { useEffect, useMemo, useState } from "react";
import {
	Badge,
	Box,
	Button,
	Heading,
	HStack,
	Image,
	Input,
	Link as ChakraLink,
	Text,
	Textarea,
	VStack,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "~/client";
import { useModelsStore } from "~/stores/models";
import { toaster } from "~/components/ui/toaster";

export default function Media() {
	const models = useModelsStore((s) => s.models);
	const setModels = useModelsStore((s) => s.setModels);
	const imageModels = useMemo(
		() => models.filter((m) => m.capabilities?.image),
		[models],
	);
	const videoModels = useMemo(
		() => models.filter((m) => m.capabilities?.video),
		[models],
	);

	// 直接打开本页时也要拉取模型，否则能力列表为空
	const { data: modelsRes } = useQuery({ queryKey: ["models"], queryFn: api.models });
	useEffect(() => {
		if (modelsRes?.models?.length) setModels(modelsRes.models);
	}, [modelsRes, setModels]);

	const qc = useQueryClient();
	const [prompt, setPrompt] = useState("");
	const [imageModel, setImageModel] = useState("");
	const [videoModel, setVideoModel] = useState("");
	const [images, setImages] = useState<string[]>([]);
	const [videoUrl, setVideoUrl] = useState<string | null>(null);
	const activeImageModel = imageModel || imageModels[0]?.name || "";
	const activeVideoModel = videoModel || videoModels[0]?.name || "";

	const { data: jobs, refetch: refetchJobs } = useQuery({
		queryKey: ["media-jobs"],
		queryFn: () => api.media.jobs(20),
		refetchInterval: (query) => {
			const list = query.state.data?.jobs ?? [];
			return list.some((j) => j.status === "queued" || j.status === "running")
				? 5000
				: false;
		},
	});

	const { data: library, refetch: refetchLibrary } = useQuery({
		queryKey: ["media-library"],
		queryFn: () => api.media.library(60),
	});

	const genImage = useMutation({
		mutationFn: () => {
			if (!activeImageModel) throw new Error("没有可用的生图模型");
			return api.media.images({ model: activeImageModel, prompt, n: 1 });
		},
		onSuccess: (res) => {
			setImages(res.urls);
			refetchLibrary();
			qc.invalidateQueries({ queryKey: ["me"] });
		},
		onError: (e: Error) => toaster.error({ title: "生成失败", description: e.message }),
	});

	const genVideo = useMutation({
		mutationFn: () => {
			if (!activeVideoModel) throw new Error("没有可用的视频模型");
			return api.media.videos({ model: activeVideoModel, prompt });
		},
		onSuccess: (res) => {
			toaster.success({ title: "视频任务已提交", description: `任务 ${res.job.id}` });
			refetchJobs();
		},
		onError: (e: Error) => toaster.error({ title: "提交失败", description: e.message }),
	});

	const succeeded = (jobs?.jobs ?? []).find((j) => j.status === "succeeded");

	return (
		<VStack align="stretch" gap={6} p={{ base: 4, md: 8 }} maxW="5xl" mx="auto">
			<HStack justify="space-between">
				<Heading size="lg">媒体生成</Heading>
				<Link to="/">
					<Button size="sm" variant="ghost">
						返回对话
					</Button>
				</Link>
			</HStack>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Textarea
					placeholder="描述你想生成的内容…"
					value={prompt}
					onChange={(e) => setPrompt(e.target.value)}
					rows={3}
				/>
				<HStack mt={3} wrap="wrap">
					<Text fontSize="sm">生图模型</Text>
					<select
						value={activeImageModel}
						onChange={(e) => setImageModel(e.target.value)}
						style={{ padding: 6, borderRadius: 8 }}
					>
						{imageModels.length === 0 && <option value="">默认</option>}
						{imageModels.map((m) => (
							<option key={m.name} value={m.name}>
								{m.display_name || m.name}
							</option>
						))}
					</select>
					<Button
						size="sm"
						disabled={!prompt.trim() || genImage.isPending}
						onClick={() => genImage.mutate()}
					>
						{genImage.isPending ? "生成中…" : "生成图片"}
					</Button>
					<Text fontSize="sm" ml={4}>
						视频模型
					</Text>
					<select
						value={activeVideoModel}
						onChange={(e) => setVideoModel(e.target.value)}
						style={{ padding: 6, borderRadius: 8 }}
					>
						{videoModels.length === 0 && <option value="">默认</option>}
						{videoModels.map((m) => (
							<option key={m.name} value={m.name}>
								{m.display_name || m.name}
							</option>
						))}
					</select>
					<Button
						size="sm"
						variant="outline"
						disabled={!prompt.trim() || genVideo.isPending}
						onClick={() => genVideo.mutate()}
					>
						{genVideo.isPending ? "提交中…" : "生成视频"}
					</Button>
				</HStack>
				{imageModels.length === 0 && videoModels.length === 0 && (
					<Text fontSize="xs" color="fg.muted" mt={3}>
						当前模型列表没有生图/视频能力，请管理员在后台为模型开启对应能力。
					</Text>
				)}
			</Box>

			{images.length > 0 && (
				<Box borderWidth={1} rounded="2xl" p={4}>
					<Heading size="sm" mb={3}>
						本次生成
					</Heading>
					<HStack wrap="wrap" gap={3}>
						{images.map((url) => (
							<ChakraLink key={url} href={url} target="_blank">
								<Image src={url} alt="generated" w="220px" rounded="lg" />
							</ChakraLink>
						))}
					</HStack>
				</Box>
			)}

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={3}>
					视频任务
				</Heading>
				<VStack align="stretch" gap={2}>
					{(jobs?.jobs ?? []).length === 0 && (
						<Text fontSize="sm" color="fg.muted">
							暂无任务
						</Text>
					)}
					{(jobs?.jobs ?? []).map((j) => (
						<HStack key={j.id} justify="space-between" borderBottomWidth={1} py={2} wrap="wrap">
							<VStack align="start" gap={0}>
								<HStack>
									<Text fontSize="sm">{j.prompt.slice(0, 40) || j.model}</Text>
									<Badge
										colorPalette={
											j.status === "succeeded"
												? "green"
												: j.status === "failed"
													? "red"
													: "blue"
										}
									>
										{j.status}
									</Badge>
								</HStack>
								<Text fontSize="xs" color="fg.muted">
									{j.model} · {j.created_at.slice(0, 19).replace("T", " ")}
									{j.error_message ? ` · ${j.error_message}` : ""}
								</Text>
							</VStack>
							{j.result_url && (
								<Button size="xs" variant="outline" onClick={() => setVideoUrl(j.result_url!)}>
									预览
								</Button>
							)}
						</HStack>
					))}
				</VStack>
				{(videoUrl ?? succeeded?.result_url) && (
					<Box mt={3}>
						<video
							src={videoUrl ?? succeeded?.result_url ?? ""}
							controls
							style={{ width: "100%", maxHeight: 480, borderRadius: 12 }}
						/>
					</Box>
				)}
			</Box>

			<Box borderWidth={1} rounded="2xl" p={4}>
				<Heading size="sm" mb={3}>
					媒体库
				</Heading>
				<HStack wrap="wrap" gap={3}>
					{(library?.items ?? []).map((f) => (
						<ChakraLink key={f.id} href={f.url} target="_blank">
							{f.mime_type.startsWith("video") ? (
								<video
									src={f.url}
									style={{ width: 180, height: 120, objectFit: "cover", borderRadius: 8 }}
								/>
							) : (
								<Image
									src={f.url}
									alt={f.file_name}
									w="180px"
									h="120px"
									objectFit="cover"
									rounded="lg"
								/>
							)}
						</ChakraLink>
					))}
				</HStack>
				{(library?.items ?? []).length === 0 && (
					<Text fontSize="sm" color="fg.muted">
						还没有生成过媒体文件
					</Text>
				)}
			</Box>
		</VStack>
	);
}
