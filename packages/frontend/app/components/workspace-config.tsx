import { Box, Button, HStack, Text, VStack } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { getDisplayApiBase, request } from "~/lib/api";
import { useAuthStore } from "~/stores/auth";

const labels = {
	expert: "专家团队",
	skill: "Skills",
	rule: "Rules",
	mcp: "MCP 引用",
};
type Resource = { id: string; kind: keyof typeof labels; name: string };
type Version = { id: string; created_at: string; active: boolean };
export function WorkspaceConfig({
	deviceId,
	workspaceId,
}: { deviceId: string; workspaceId: string }) {
	const user = useAuthStore((s) => s.user?.id);
	const [open, setOpen] = useState(false);
	const [selected, setSelected] = useState<string[]>([]);
	const path = `/api/remote/v1/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(workspaceId)}/config`;
	const key = [getDisplayApiBase(), user, path];
	const cache = useQueryClient();
	const catalog = useQuery({
		queryKey: [...key, "catalog"],
		enabled: open,
		queryFn: ({ signal }) =>
			request<{ resources: Resource[] }>(`${path}/catalog`, { signal }),
	});
	const versions = useQuery({
		queryKey: [...key, "versions"],
		enabled: open,
		queryFn: ({ signal }) =>
			request<{ versions: Version[] }>(`${path}/versions`, { signal }),
	});
	const mutate = useMutation({
		mutationFn: async (version?: string) => {
			if (version)
				return request(`${path}/active/${encodeURIComponent(version)}`, {
					method: "PUT",
				});
			const resources = catalog.data?.resources
				.filter((r) => selected.includes(`${r.kind}:${r.id}`))
				.map(({ kind, id }) => ({ kind, id }));
			return request(`${path}/versions`, {
				method: "POST",
				body: JSON.stringify({ resources }),
			});
		},
		onSuccess: () =>
			cache.invalidateQueries({ queryKey: [...key, "versions"] }),
	});
	return (
		<Box mb={3}>
			<Button
				size="sm"
				variant="outline"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				工作区配置版本
			</Button>
			{open && (
				<VStack align="stretch" borderWidth="1px" rounded="md" p={3} mt={2}>
					<Text>选择资源创建版本，再启用该版本。空版本可清除分配。</Text>
					{catalog.data?.resources.map((r) => {
						const value = `${r.kind}:${r.id}`;
						return (
							<label key={value}>
								<input
									type="checkbox"
									checked={selected.includes(value)}
									onChange={(e) =>
										setSelected(
											e.target.checked
												? [...selected, value]
												: selected.filter((s) => s !== value),
										)
									}
								/>{" "}
								{labels[r.kind]} · {r.name}
							</label>
						);
					})}
					<Button
						alignSelf="start"
						size="sm"
						disabled={!catalog.data || mutate.isPending || selected.length > 32}
						onClick={() => mutate.mutate(undefined)}
					>
						保存新版本
					</Button>
					{versions.data?.versions.length === 0 && <Text>尚无配置版本</Text>}
					{versions.data?.versions.map((v) => (
						<HStack key={v.id} flexWrap="wrap">
							<Text>
								{new Date(v.created_at).toLocaleString()} · {v.id.slice(0, 8)}
							</Text>
							{v.active ? (
								<Text>当前版本</Text>
							) : (
								<Button
									size="xs"
									disabled={mutate.isPending}
									onClick={() => mutate.mutate(v.id)}
								>
									切换到此版本
								</Button>
							)}
						</HStack>
					))}
					{(mutate.error || catalog.error || versions.error) && (
						<Text role="alert">
							{(mutate.error || catalog.error || versions.error)?.message}
						</Text>
					)}
				</VStack>
			)}
		</Box>
	);
}
