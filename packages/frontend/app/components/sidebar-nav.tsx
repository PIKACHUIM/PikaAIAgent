import {
	Button,
	type ButtonProps,
	Icon,
	Separator,
	Text,
	VStack,
} from "@chakra-ui/react";
import {
	Format,
	checkPermissions,
	requestPermissions,
	scan,
} from "@tauri-apps/plugin-barcode-scanner";
import { platform } from "@tauri-apps/plugin-os";
import { useRef } from "react";
import type { IconType } from "react-icons";
import {
	LuCable,
	LuCreditCard,
	LuDownload,
	LuFolderKanban,
	LuFolderOpen,
	LuImage,
	LuLanguages,
	LuListTodo,
	LuLogOut,
	LuMonitor,
	LuMoon,
	LuPuzzle,
	LuScanLine,
	LuSettings,
	LuShield,
	LuSun,
	LuUsers,
} from "react-icons/lu";
import { useLocation, useNavigate } from "react-router";
import {
	ConfirmLoginDialog,
	type ConfirmLoginDialogRef,
} from "~/components/dialogs/confirm-login-dialog";
import { Avatar } from "~/components/ui/avatar";
import { useColorMode } from "~/components/ui/color-mode";
import { toaster } from "~/components/ui/toaster";
import { type I18nKey, useLangStore, useT } from "~/lib/i18n";
import { useAuthStore } from "~/stores/auth";

/** 侧边栏主导航：对话记录之下、设置之上 */
const MAIN_NAV_ITEMS: Array<{
	to: string;
	labelKey: I18nKey;
	icon: IconType;
	adminOnly?: boolean;
	/** 需要 Sahayi 云端账号，免登录模式下隐藏 */
	accountOnly?: boolean;
}> = [
	{ to: "/workbench", labelKey: "menu.workbench", icon: LuListTodo },
	{ to: "/workspaces", labelKey: "menu.workspaces", icon: LuFolderKanban },
	{ to: "/skills", labelKey: "menu.skills", icon: LuPuzzle },
	{ to: "/agents", labelKey: "menu.agents", icon: LuUsers },
	{ to: "/devices", labelKey: "menu.devices", icon: LuMonitor, accountOnly: true },
	{ to: "/recharge", labelKey: "menu.recharge", icon: LuCreditCard, accountOnly: true },
	{ to: "/local", labelKey: "menu.local", icon: LuFolderOpen },
	{ to: "/media", labelKey: "menu.media", icon: LuImage },
	{ to: "/connect", labelKey: "menu.connect", icon: LuCable },
	{ to: "/admin", labelKey: "menu.admin", icon: LuShield, adminOnly: true },
];

/** 二维码现在是一个 /qr?c=xxx 授权链接，扫码后取出其中的 content */
function extractQrContent(raw: string): string {
	const text = raw.trim();
	try {
		const url = new URL(text);
		const c = url.searchParams.get("c");
		if (c) return c;
	} catch {
		/* 不是链接，按原始内容处理 */
	}
	return text;
}

/** 当前运行环境：浏览器 / 移动端 / 桌面端 */
function currentPlatform(): "web" | "mobile" | "desktop" {
	try {
		const p = platform();
		if (p === "android" || p === "ios") return "mobile";
		return "desktop";
	} catch {
		return "web";
	}
}

const itemProps: ButtonProps = {
	variant: "ghost",
	size: "sm",
	h: "8",
	w: "full",
	rounded: "md",
	justifyContent: "start",
	gap: 3,
	px: 2,
};

function SidebarNavItem({
	icon,
	label,
	active,
	danger,
	onClick,
}: {
	icon: IconType;
	label: string;
	active?: boolean;
	danger?: boolean;
	onClick?: () => void;
}) {
	return (
		<Button
			{...itemProps}
			variant={active ? "subtle" : "ghost"}
			title={label}
			onClick={onClick}
			{...(danger
				? { color: "fg.error", _hover: { bg: "bg.error", color: "fg.error" } }
				: {
						color: active ? "fg" : "fg.muted",
						fontWeight: active ? "medium" : "normal",
						_hover: { color: "fg", bg: "bg.muted" },
					})}
		>
			<Icon as={icon} boxSize={4} flexShrink={0} />
			<Text fontSize="sm" truncate>
				{label}
			</Text>
		</Button>
	);
}

function isActivePath(pathname: string, to: string): boolean {
	return pathname === to || pathname.startsWith(`${to}/`);
}

/** 功能入口：工作台、工作空间、技能、Agent、充值、本地、媒体、连接、管理后台 */
export function SidebarMainNav({ onNavigate }: { onNavigate?: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const user = useAuthStore((state) => state.user);
	const guest = useAuthStore((state) => state.guest);

	return (
		<VStack align="stretch" gap={0.5}>
			{MAIN_NAV_ITEMS.filter((item) => {
				if (item.adminOnly && user?.role !== "admin") return false;
				if (item.accountOnly && guest) return false;
				return true;
			}).map((item) => (
				<SidebarNavItem
					key={item.to}
					icon={item.icon}
					label={t(item.labelKey)}
					active={isActivePath(pathname, item.to)}
					onClick={() => {
						onNavigate?.();
						navigate(item.to, { viewTransition: true });
					}}
				/>
			))}
		</VStack>
	);
}

/** 侧边栏底部：设置、主题、语言、扫码、下载与退出 */
export function SidebarUtilityNav({ onNavigate }: { onNavigate?: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const lang = useLangStore((state) => state.lang);
	const toggleLang = useLangStore((state) => state.toggleLang);
	const { colorMode, toggleColorMode } = useColorMode();
	const confirmLoginDialogRef = useRef<ConfirmLoginDialogRef>(null);
	const device = currentPlatform();

	async function scanBarcode() {
		try {
			const permission = await checkPermissions();
			if (permission !== "granted") {
				const newPermission = await requestPermissions();
				if (newPermission !== "granted") {
					toaster.error({
						title: "权限错误",
						description: "需要相机权限才能进行扫码",
					});
					return;
				}
			}
			const result = await scan({
				windowed: false,
				formats: [Format.QRCode],
			});
			if (result?.content) {
				const qrContent = extractQrContent(result.content);
				toaster.success({
					title: "扫描成功",
					description: "请在下方确认登录",
				});
				confirmLoginDialogRef.current?.open(qrContent);
			} else {
				toaster.error({
					title: "扫描失败",
					description: "未能识别二维码",
				});
			}
		} catch (error: any) {
			toaster.error({
				title: "扫描失败",
				description: error.message || "未知错误",
			});
		}
	}

	return (
		<>
			<VStack align="stretch" gap={0.5}>
				<SidebarNavItem
					icon={LuSettings}
					label={t("menu.settings")}
					active={isActivePath(pathname, "/settings")}
					onClick={() => {
						onNavigate?.();
						navigate("/settings", { viewTransition: true });
					}}
				/>
				<SidebarNavItem
					icon={colorMode === "dark" ? LuSun : LuMoon}
					label={`${t("menu.theme")}：${
						colorMode === "dark"
							? t("menu.themeLight")
							: t("menu.themeDark")
					}`}
					onClick={toggleColorMode}
				/>
				<SidebarNavItem
					icon={LuLanguages}
					label={`${t("menu.language")}：${lang === "zh" ? "English" : "中文"}`}
					onClick={toggleLang}
				/>
				{device === "mobile" && (
					<SidebarNavItem
						icon={LuScanLine}
						label={t("menu.scan")}
						onClick={scanBarcode}
					/>
				)}
				{device === "web" && (
					<SidebarNavItem icon={LuDownload} label={t("menu.download")} />
				)}
			</VStack>
			<Separator my={1} />
			<SidebarNavItem
				icon={LuLogOut}
				label={t("menu.signout")}
				danger
				onClick={() => {
					useAuthStore.getState().signOut();
					onNavigate?.();
					navigate("/signin", { viewTransition: true });
				}}
			/>
			<ConfirmLoginDialog
				ref={confirmLoginDialogRef}
				onConfirmed={() => {
					onNavigate?.();
					navigate("/", { viewTransition: true });
				}}
				onCanceled={() => {
					onNavigate?.();
					navigate("/", { viewTransition: true });
				}}
			/>
		</>
	);
}

export function AccountFooter({ onNavigate }: { onNavigate?: () => void }) {
	const user = useAuthStore((state) => state.user);
	const guest = useAuthStore((state) => state.guest);
	const mode = useAuthStore((state) => state.mode);
	const navigate = useNavigate();
	const t = useT();

	const label = guest
		? mode === "sub2api"
			? "sub2api 模式"
			: "本地 API 模式"
		: (user?.username ?? "未登录");

	return (
		<Button
			variant="ghost"
			size="md"
			w="full"
			rounded="md"
			justifyContent="start"
			gap={2}
			title={guest ? "连接设置" : t("menu.settings")}
			onClick={() => {
				onNavigate?.();
				navigate(guest ? "/connect" : "/settings", { viewTransition: true });
			}}
		>
			<Avatar name={label} src={user?.avatar} size="xs" />
			<Text fontSize="sm" truncate>
				{label}
			</Text>
			<Icon as={LuSettings} boxSize={4} ml="auto" color="fg.muted" />
		</Button>
	);
}
