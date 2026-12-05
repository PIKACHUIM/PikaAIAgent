import { Button, HStack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { getDisplayApiBase, request } from "~/lib/api";
import {
	readRecent,
	recentEndpoint,
	recentLink,
	recentSession,
} from "~/lib/remote-recent";
import { useAuthStore } from "~/stores/auth";
export function RecentSessionLinks() {
	const userId = useAuthStore((s) => s.user?.id);
	const base = getDisplayApiBase();
	const center = useQuery({
		queryKey: ["remote-recent", base, userId],
		enabled: !!userId,
		retry: false,
		queryFn: ({ signal }) =>
			request<{ session: unknown }>(recentEndpoint, { signal }),
	});
	if (!userId) return null;
	const synced = recentSession(center.data?.session),
		local = readRecent(base, userId);
	return (
		<HStack flexWrap="wrap" w="full" px={3}>
			{synced && (
				<Button size="sm" asChild>
					<Link to={recentLink(synced)}>继续账号最近设备对话</Link>
				</Button>
			)}
			{local && (
				<Button size="sm" variant="outline" asChild>
					<Link to={recentLink(local)}>继续本机最近设备对话</Link>
				</Button>
			)}
			{center.isError && (
				<Text fontSize="sm" color="fg.muted">
					无法读取账号最近设备对话
				</Text>
			)}
		</HStack>
	);
}
