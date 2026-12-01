import {
	LuSettings,
	LuLogOut,
	LuDownload,
	LuScanLine,
	LuImage,
	LuListTodo,
	LuLanguages,
	LuFolderOpen,
	LuSun,
	LuMoon,
} from "react-icons/lu";
import { Button, Icon, Text } from "@chakra-ui/react";
import { useNavigate } from "react-router";
import { useRef } from "react";
import {
	scan,
	Format,
	checkPermissions,
	requestPermissions,
} from "@tauri-apps/plugin-barcode-scanner";
import {
	MenuItem,
	MenuContent,
	MenuRoot,
	MenuTrigger,
} from "~/components/ui/menu";
import { Avatar } from "~/components/ui/avatar";
import { useAuthStore } from "~/stores/auth";
import { useT, useLangStore } from "~/lib/i18n";
import { useColorMode } from "~/components/ui/color-mode";
import { toaster } from "~/components/ui/toaster";
import { authClient } from "~/client";
import {
	ConfirmLoginDialog,
	type ConfirmLoginDialogRef,
} from "~/components/dialogs/confirm-login-dialog";

export function ProfileMenu() {
	const user = useAuthStore((state) => state.user);
	const navigate = useNavigate();
	const t = useT();
	const lang = useLangStore((state) => state.lang);
	const toggleLang = useLangStore((state) => state.toggleLang);
	const { colorMode, toggleColorMode } = useColorMode();
	const confirmLoginDialogRef = useRef<ConfirmLoginDialogRef>(null);

	function signout() {
		useAuthStore.getState().signOut();
		navigate("/signin", {
			viewTransition: true,
		});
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
			<MenuRoot>
				<MenuTrigger asChild>
					<Button variant="ghost" w="full" justifyContent="start" size="md">
						<Avatar name={user?.username} src={user?.avatar} size="xs" />
						<Text fontSize="sm">{user?.username}</Text>
					</Button>
				</MenuTrigger>
				<MenuContent w={60} rounded="2xl" zIndex={10000}>
					<MenuItem
						value="settings"
						rounded="xl"
						onClick={() => navigate("/settings")}
					>
						<Icon as={LuSettings} />
						<Text>{t("menu.settings")}</Text>
					</MenuItem>
					<MenuItem
						value="workbench"
						rounded="xl"
						onClick={() => navigate("/workbench")}
					>
						<Icon as={LuListTodo} />
						<Text>{t("menu.workbench")}</Text>
					</MenuItem>
					<MenuItem
						value="workspaces"
						rounded="xl"
						onClick={() => navigate("/workspaces")}
					>
						<Icon as={LuImage} />
						<Text>{t("menu.workspaces")}</Text>
					</MenuItem>
					<MenuItem
						value="skills"
						rounded="xl"
						onClick={() => navigate("/skills")}
					>
						<Icon as={LuSettings} />
						<Text>{t("menu.skills")}</Text>
					</MenuItem>
					<MenuItem
						value="agents"
						rounded="xl"
						onClick={() => navigate("/agents")}
					>
						<Icon as={LuListTodo} />
						<Text>{t("menu.agents")}</Text>
					</MenuItem>
					<MenuItem
						value="recharge"
						rounded="xl"
						onClick={() => navigate("/recharge")}
					>
						<Icon as={LuSettings} />
						<Text>{t("menu.recharge")}</Text>
					</MenuItem>
					<MenuItem
						value="local"
						rounded="xl"
						onClick={() => navigate("/local")}
					>
						<Icon as={LuFolderOpen} />
						<Text>{t("menu.local")}</Text>
					</MenuItem>
					<MenuItem
						value="media"
						rounded="xl"
						onClick={() => navigate("/media")}
					>
						<Icon as={LuImage} />
						<Text>{t("menu.media")}</Text>
					</MenuItem>
					<MenuItem
						value="connect"
						rounded="xl"
						onClick={() => navigate("/connect")}
					>
						<Icon as={LuSettings} />
						<Text>{t("menu.connect")}</Text>
					</MenuItem>
					{user?.role === "admin" && (
						<MenuItem
							value="admin"
							rounded="xl"
							onClick={() => navigate("/admin")}
						>
							<Icon as={LuSettings} />
							<Text>{t("menu.admin")}</Text>
						</MenuItem>
					)}
					<MenuItem value="theme" rounded="xl" onClick={toggleColorMode}>
						<Icon as={colorMode === "dark" ? LuSun : LuMoon} />
						<Text>
							{t("menu.theme")}：{colorMode === "dark" ? t("menu.themeLight") : t("menu.themeDark")}
						</Text>
					</MenuItem>
					<MenuItem value="lang" rounded="xl" onClick={toggleLang}>
						<Icon as={LuLanguages} />
						<Text>{t("menu.language")}：{lang === "zh" ? "English" : "中文"}</Text>
					</MenuItem>
					<MenuItem value="scan" onClick={scanBarcode} rounded="xl">
						<Icon as={LuScanLine} />
						<Text>{t("menu.scan")}</Text>
					</MenuItem>
					<MenuItem value="download" rounded="xl">
						<Icon as={LuDownload} />
						<Text>{t("menu.download")}</Text>
					</MenuItem>
					<MenuItem value="signout" onClick={signout} rounded="xl">
						<Icon as={LuLogOut} />
						<Text>{t("menu.signout")}</Text>
					</MenuItem>
				</MenuContent>
			</MenuRoot>
			<ConfirmLoginDialog
				ref={confirmLoginDialogRef}
				onConfirmed={() => {
					navigate("/", {
						viewTransition: true,
					});
				}}
				onCanceled={() => {
					navigate("/", {
						viewTransition: true,
					});
				}}
			/>
		</>
	);
}
