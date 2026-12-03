import {
	Box,
	Button,
	Center,
	HStack,
	Icon,
	IconButton,
	Separator,
	Spacer,
	Spinner,
	Text,
	VStack,
} from "@chakra-ui/react";
import { memo, useEffect, useRef, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	LuChevronDown,
	LuEllipsis,
	LuMenu,
	LuMessageSquarePlus,
	LuPencil,
	LuRefreshCcw,
	LuTrash,
} from "react-icons/lu";
import {
	Link,
	Outlet,
	redirect,
	useLocation,
	useNavigate,
	type ClientLoaderFunctionArgs,
} from "react-router";
import {
	DrawerBackdrop,
	DrawerCloseTrigger,
	DrawerContent,
	DrawerHeader,
	DrawerRoot,
	DrawerTrigger,
} from "~/components/ui/drawer";
import { SearchDialog } from "~/components/dialogs/search-dialog";
import { chatClient } from "~/client";
import {
	DeleteConversationDialog,
	type DeleteConversationDialogRef,
} from "~/components/dialogs/delete-conversation-dialog";
import {
	RenameConversationDialog,
	type RenameConversationDialogRef,
} from "~/components/dialogs/rename-conversation-dialog";
import {
	AccountFooter,
	SidebarMainNav,
	SidebarUtilityNav,
} from "~/components/sidebar-nav";
import { MenuContent, MenuItem, MenuRoot } from "~/components/ui/menu";
import { DEFAULT_CONVERSATION_ID, useChatStore } from "~/stores/chat";
import { useConversationsStore } from "~/stores/conversations";
import { useAuthStore } from "~/stores/auth";
import { useT } from "~/lib/i18n";

const CONVERSATIONS_OPEN_KEY = "pika-sidebar-conversations-open";

export async function clientLoader({ params }: ClientLoaderFunctionArgs) {
	try {
		const { token, guest } = useAuthStore.getState();
		// 免登录模式（本地 API / sub2api）没有云端 token，同样放行
		if (!token && !guest) {
			return redirect("/signin");
		}
		useChatStore
			.getState()
			.setActiveConversationId(params.id ?? DEFAULT_CONVERSATION_ID);
	} catch (error) {
		console.error(error);
		return redirect("/signin");
	}
}

/** 侧边栏唯一内容：新建对话 → 对话记录 → 功能入口 → 设置区 */
function SidebarBody({ onNavigate }: { onNavigate?: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const isLoading = useIsFetching({ queryKey: ["conversations"] });
	const [convOpen, setConvOpen] = useState(true);

	useEffect(() => {
		const stored = window.localStorage.getItem(CONVERSATIONS_OPEN_KEY);
		if (stored !== null) setConvOpen(stored === "1");
	}, []);

	function toggleConversations() {
		const next = !convOpen;
		setConvOpen(next);
		window.localStorage.setItem(CONVERSATIONS_OPEN_KEY, next ? "1" : "0");
	}

	function startNewChat() {
		useChatStore.getState().setActiveConversationId(DEFAULT_CONVERSATION_ID);
		onNavigate?.();
		navigate("/", { viewTransition: true });
	}

	return (
		<VStack
			h="full"
			w="full"
			gap={2}
			p={2}
			align="stretch"
			overflowY="auto"
			css={{ scrollbarWidth: "thin" }}
		>
			<Button
				variant="subtle"
				size="sm"
				h="9"
				rounded="md"
				justifyContent="start"
				gap={2}
				flexShrink={0}
				onClick={startNewChat}
			>
				<Icon as={LuMessageSquarePlus} boxSize={4} />
				<Text fontSize="sm" fontWeight="medium">
					{t("layout.newChat")}
				</Text>
			</Button>

			<VStack
				flex={convOpen ? 1 : "none"}
				minH={convOpen ? "6rem" : 0}
				gap={0}
				align="stretch"
			>
				<HStack gap={0.5} pl={1}>
					<Button
						variant="ghost"
						size="sm"
						flex={1}
						justifyContent="flex-start"
						gap={1.5}
						px={1}
						color="fg.muted"
						_hover={{ color: "fg", bg: "transparent" }}
						onClick={toggleConversations}
					>
						<Icon
							as={LuChevronDown}
							boxSize={3.5}
							transition="transform 0.15s"
							transform={convOpen ? "rotate(0deg)" : "rotate(-90deg)"}
						/>
						<Text fontSize="xs" fontWeight="semibold" letterSpacing="wider">
							{t("layout.conversations")}
						</Text>
					</Button>
					<SearchDialog placement="center" triggerSize="sm" />
					<IconButton
						variant="ghost"
						size="sm"
						rounded="md"
						aria-label="刷新对话"
						loading={isLoading > 0}
						onClick={() => {
							queryClient.invalidateQueries({ queryKey: ["conversations"] });
						}}
					>
						<Icon as={LuRefreshCcw} boxSize={4} />
					</IconButton>
				</HStack>
				{convOpen && (
					<Box
						flex={1}
						minH={0}
						overflowY="auto"
						overflowX="hidden"
						css={{ scrollbarWidth: "thin" }}
					>
						<ConversationList onNavigate={onNavigate} />
					</Box>
				)}
			</VStack>

			<Separator flexShrink={0} />
			<SidebarMainNav onNavigate={onNavigate} />
			<Separator flexShrink={0} />
			<SidebarUtilityNav onNavigate={onNavigate} />
			<AccountFooter onNavigate={onNavigate} />
		</VStack>
	);
}

export default function Layout() {
	const { pathname } = useLocation();
	const isChat = pathname === "/" || pathname.startsWith("/chat/");

	return (
		<HStack h="dvh" w="full" overflow="hidden" gap={0}>
			<VStack
				w="17rem"
				display={{ base: "none", md: "flex" }}
				h="full"
				flexShrink={0}
				borderRightWidth={1}
				borderColor="border.muted"
				bg="bg.pannel"
			>
				<SidebarBody />
			</VStack>
			<VStack flex={1} h="full" minW={0} gap={0} bg="bg.subtle">
				{!isChat && (
					<HStack
						display={{ base: "flex", md: "none" }}
						w="full"
						px={2}
						py={1.5}
						gap={2}
						borderBottomWidth={1}
						borderColor="border.muted"
						bg="bg.pannel"
					>
						<MobileDrawer />
						<Text fontSize="sm" fontWeight="semibold">
							Pika AI
						</Text>
					</HStack>
				)}
				<Box
					flex={1}
					minH={0}
					w="full"
					overflowY={isChat ? "hidden" : "auto"}
				>
					<Outlet />
				</Box>
			</VStack>
		</HStack>
	);
}

const ConversationItem = memo(
	({
		conversation,
		isActive,
		onMenuTriggerClick,
		onNavigate,
	}: {
		conversation: { id: string; title: string };
		isActive: boolean;
		onMenuTriggerClick: (
			conversationId: string,
			buttonElement: HTMLButtonElement,
		) => void;
		onNavigate?: () => void;
	}) => {
		const navigate = useNavigate();
		const { setActiveConversationId } = useChatStore();
		return (
			<HStack w="full" gap={0}>
				<Button
					position="relative"
					variant={isActive ? "subtle" : "ghost"}
					size="sm"
					w="full"
					justifyContent="start"
					rounded="md"
					color={isActive ? "fg" : "fg.muted"}
					_hover={{ color: "fg", bg: "bg.muted" }}
					onClick={() => {
						onNavigate?.();
						setActiveConversationId(conversation.id);
						navigate(`/chat/${conversation.id}`, {
							replace: true,
							viewTransition: true,
						});
					}}
				>
					<Text truncate maxW="calc(100% - 28px)" fontSize="sm">
						{conversation.title}
					</Text>
				</Button>
				<IconButton
					position="relative"
					left={-7}
					size="xs"
					variant="plain"
					data-menu-trigger="true"
					onClick={(e) => {
						e.stopPropagation();
						e.preventDefault();
						onMenuTriggerClick(conversation.id, e.currentTarget);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.stopPropagation();
							e.preventDefault();
							onMenuTriggerClick(conversation.id, e.currentTarget);
						}
					}}
				>
					<Icon as={LuEllipsis} />
				</IconButton>
			</HStack>
		);
	},
);

export function ConversationList({ onNavigate }: { onNavigate?: () => void }) {
	const { activeConversationId } = useChatStore();
	const { pathname } = useLocation();
	const onChatPage = pathname.startsWith("/chat/");
	const {
		conversations,
		setConversations,
		removeConversation,
		renameConversation,
	} = useConversationsStore();

	const [menuConversationId, setMenuConversationId] = useState<string | null>(
		null,
	);
	const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number }>({
		x: 0,
		y: 0,
	});

	function handleMenuTriggerClick(
		conversationId: string,
		buttonElement: HTMLButtonElement,
	) {
		if (menuConversationId === conversationId) {
			setMenuConversationId(null);
			setTimeout(() => {
				setAnchorPoint({
					x: 0,
					y: 0,
				});
			}, 100);
		} else {
			const rect = buttonElement.getBoundingClientRect();
			setAnchorPoint({
				x: rect.right,
				y: rect.top + rect.height / 2,
			});
			setMenuConversationId(conversationId);
		}
	}

	const deleteDialogRef = useRef<DeleteConversationDialogRef>(null);
	const renameDialogRef = useRef<RenameConversationDialogRef>(null);

	const { isLoading } = useQuery({
		queryKey: ["conversations", "good"],
		queryFn: async () => {
			const { conversations } = await chatClient.listConversations({});
			setConversations(conversations);
			return conversations;
		},
	});

	return (
		<VStack w="full" gap={0.5} py={1}>
			{isLoading && (
				<Center w="full" py={4}>
					<Spinner size="sm" />
				</Center>
			)}
			{!isLoading && (conversations?.length ?? 0) === 0 && (
				<Text px={2} py={2} fontSize="xs" color="fg.muted">
					还没有对话记录
				</Text>
			)}
			{conversations?.map((conversation) => (
				<ConversationItem
					key={conversation.id}
					conversation={conversation}
					isActive={
						onChatPage && activeConversationId === conversation.id
					}
					onMenuTriggerClick={handleMenuTriggerClick}
					onNavigate={onNavigate}
				/>
			))}
			<DeleteConversationDialog
				ref={deleteDialogRef}
				onDeleted={removeConversation}
			/>
			<RenameConversationDialog
				ref={renameDialogRef}
				onRenamed={renameConversation}
			/>
			<MenuRoot
				composite
				open={menuConversationId !== null}
				anchorPoint={anchorPoint}
				onSelect={(e) => {
					const value = e.value;
					if (!menuConversationId) return;
					if (value === "rename") {
						const title = conversations?.find(
							(c) => c.id === menuConversationId,
						)?.title;
						if (!title) return;
						renameDialogRef.current?.open(menuConversationId, title);
					} else if (value === "delete") {
						deleteDialogRef.current?.open(menuConversationId);
					}
					setMenuConversationId(null);
					setTimeout(() => {
						setAnchorPoint({
							x: 0,
							y: 0,
						});
					}, 100);
				}}
			>
				<MenuContent zIndex={10000}>
					<MenuItem value="rename">
						<Icon as={LuPencil} />
						<Text>重命名</Text>
					</MenuItem>
					<MenuItem
						value="delete"
						color="fg.error"
						_hover={{ bg: "bg.error", color: "fg.error" }}
					>
						<Icon as={LuTrash} />
						<Text>删除</Text>
					</MenuItem>
				</MenuContent>
			</MenuRoot>
		</VStack>
	);
}

export function MobileDrawer() {
	const [open, setOpen] = useState(false);
	const close = () => setOpen(false);

	return (
		<DrawerRoot
			placement="start"
			open={open}
			size="xs"
			onOpenChange={(e) => setOpen(e.open)}
		>
			<DrawerBackdrop />
			<DrawerTrigger asChild>
				<IconButton variant="ghost" size="sm" aria-label="打开菜单">
					<Icon as={LuMenu} />
				</IconButton>
			</DrawerTrigger>
			<DrawerContent maxW="18rem" p={0} display="flex" flexDir="column">
				<DrawerHeader p={2} borderBottomWidth={1} borderColor="border.muted">
					<HStack w="full" gap={2}>
						<Button
							asChild
							variant="ghost"
							size="sm"
							justifyContent="start"
							px={1}
						>
							<Link to="/" viewTransition onClick={close}>
								<Text fontWeight="semibold">Pika AI</Text>
							</Link>
						</Button>
						<Spacer />
						<DrawerCloseTrigger />
					</HStack>
				</DrawerHeader>
				<Box flex={1} minH={0} overflow="hidden">
					<SidebarBody onNavigate={close} />
				</Box>
			</DrawerContent>
		</DrawerRoot>
	);
}
