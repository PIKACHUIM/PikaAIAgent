import {
	Button,
	type ButtonProps,
	Collapsible,
	HStack,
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
import { useEffect, useRef, useState } from "react";
import type { IconType } from "react-icons";
import {
	LuCable,
	LuChevronDown,
	LuCreditCard,
	LuDownload,
	LuFolderKanban,
	LuFolderOpen,
	LuImage,
	LuLanguages,
	LuLayoutList,
	LuListTodo,
	LuLogOut,
	LuMoon,
	LuPuzzle,
	LuScanLine,
	LuSettings,
	LuShield,
	LuSun,
	LuUsers,
} from "react-icons/lu";
import { useLocation, useNavigate } from "react-router";
import { authClient } from "~/client";
import {
	ConfirmLoginDialog,
	type ConfirmLoginDialogRef,
} from "~/components/dialogs/confirm-login-dialog";
import { Avatar } from "~/components/ui/avatar";
import { useColorMode } from "~/components/ui/color-mode";
import { toaster } from "~/components/ui/toaster";
import { type I18nKey, useLangStore, useT } from "~/lib/i18n";
import { useAuthStore } from "~/stores/auth";

const NAV_ITEMS: Array<{
	to: string;
	labelKey: I18nKey;
	icon: IconType;
	adminOnly?: boolean;
}> = [
	{ to: "/settings", labelKey: "menu.settings", icon: LuSettings },
	{ to: "/workbench", labelKey: "menu.workbench", icon: LuListTodo },
	{ to: "/workspaces", labelKey: "menu.workspaces", icon: LuFolderKanban },
	{ to: "/skills", labelKey: "menu.skills", icon: LuPuzzle },
	{ to: "/agents", labelKey: "menu.agents", icon: LuUsers },
	{ to: "/recharge", labelKey: "menu.recharge", icon: LuCreditCard },
	{ to: "/local", labelKey: "menu.local", icon: LuFolderOpen },
	{ to: "/media", labelKey: "menu.media", icon: LuImage },
	{ to: "/connect", labelKey: "menu.connect", icon: LuCable },
	{ to: "/admin", labelKey: "menu.admin", icon: LuShield, adminOnly: true },
];

const STORAGE_KEY = "pika-sidebar-nav-open";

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
				: {})}
		>
			<Icon as={icon} boxSize={4} flexShrink={0} />
			<Text fontSize="sm" truncate>
				{label}
			</Text>
		</Button>
	);
}

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const user = useAuthStore((state) => state.user);
	const lang = useLangStore((state) => state.lang);
	const toggleLang = useLangStore((state) => state.toggleLang);
	const { colorMode, toggleColorMode } = useColorMode();
	const confirmLoginDialogRef = useRef<ConfirmLoginDialogRef>(null);

	const [open, setOpen] = useState(true);

	useEffect(() => {
		const stored = window.localStorage.getItem(STORAGE_KEY);
		if (stored !== null) setOpen(stored === "1");
	}, []);

	function handleOpenChange(details: { open: boolean }) {
		setOpen(details.open);
		window.localStorage.setItem(STORAGE_KEY, details.open ? "1" : "0");
	}

	function go(to: string) {
		onNavigate?.();
		navigate(to, { viewTransition: true });
	}

	function signout() {
		useAuthStore.getState().signOut();
		onNavigate?.();
		navigate("/signin", { viewTransition: true });
	}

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
				toaster.success({
					title: "扫描成功",
					description: result.content,
				});
				await authClient.scanQrCode({
					qrCodeId: result.content,
				});
				confirmLoginDialogRef.current?.open(result.content);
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
			<Collapsible.Root open={open} onOpenChange={handleOpenChange}>
				<Collapsible.Trigger asChild>
					<Button
						{...itemProps}
						justifyContent="space-between"
						color="fg.muted"
						_hover={{ color: "fg" }}
					>
						<HStack gap={2}>
							<Icon as={LuLayoutList} boxSize={4} />
							<Text fontSize="xs" fontWeight="medium" letterSpacing="wide">
								{t("layout.nav")}
							</Text>
						</HStack>
						<Icon
							as={LuChevronDown}
							boxSize={4}
							transition="transform 0.2s"
							transform={open ? "rotate(0deg)" : "rotate(-90deg)"}
						/>
					</Button>
				</Collapsible.Trigger>
				<Collapsible.Content>
					<VStack
						align="stretch"
						gap={0.5}
						py={1}
						overflowY="auto"
						maxH="max(8rem, calc(100dvh - 24rem))"
						css={{ scrollbarWidth: "thin" }}
					>
						{NAV_ITEMS.filter(
							(item) => !item.adminOnly || user?.role === "admin",
						).map((item) => (
							<SidebarNavItem
								key={item.to}
								icon={item.icon}
								label={t(item.labelKey)}
								active={
									pathname === item.to || pathname.startsWith(`${item.to}/`)
								}
								onClick={() => go(item.to)}
							/>
						))}
						<Separator my={1} />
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
						<SidebarNavItem
							icon={LuScanLine}
							label={t("menu.scan")}
							onClick={scanBarcode}
						/>
						<SidebarNavItem icon={LuDownload} label={t("menu.download")} />
						<Separator my={1} />
						<SidebarNavItem
							icon={LuLogOut}
							label={t("menu.signout")}
							danger
							onClick={signout}
						/>
					</VStack>
				</Collapsible.Content>
			</Collapsible.Root>
			<ConfirmLoginDialog
				ref={confirmLoginDialogRef}
				onConfirmed={() => {
					navigate("/", { viewTransition: true });
				}}
				onCanceled={() => {
					navigate("/", { viewTransition: true });
				}}
			/>
		</>
	);
}

export function AccountFooter({ onNavigate }: { onNavigate?: () => void }) {
	const user = useAuthStore((state) => state.user);
	const navigate = useNavigate();
	const t = useT();

	return (
		<Button
			variant="ghost"
			size="md"
			w="full"
			rounded="md"
			justifyContent="start"
			gap={2}
			title={t("menu.settings")}
			onClick={() => {
				onNavigate?.();
				navigate("/settings", { viewTransition: true });
			}}
		>
			<Avatar name={user?.username} src={user?.avatar} size="xs" />
			<Text fontSize="sm" truncate>
				{user?.username}
			</Text>
			<Icon as={LuSettings} boxSize={4} ml="auto" color="fg.muted" />
		</Button>
	);
}
