/**
 * 轻量 i18n：中文 / English
 * 仅覆盖导航与主要功能页文案，聊天内容不翻译。
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Lang = "zh" | "en";

const zh = {
	"menu.settings": "设置",
	"menu.workbench": "工作台",
	"menu.workspaces": "工作空间",
	"menu.skills": "技能与扩展",
	"menu.agents": "Agent 团队",
	"menu.devices": "设备管理",
	"menu.recharge": "充值中心",
	"menu.local": "本地工作区",
	"menu.media": "媒体生成",
	"menu.connect": "连接设置",
	"menu.admin": "管理后台",
	"menu.scan": "扫描",
	"menu.download": "下载客户端",
	"menu.signout": "退出登录",
	"menu.language": "语言",
	"menu.theme": "主题",
	"menu.themeLight": "浅色",
	"menu.themeDark": "深色",
	"layout.newChat": "新建对话",
	"layout.conversations": "对话记录",
	"layout.rename": "重命名",
	"layout.delete": "删除",
	"layout.nav": "功能导航",
	"agents.title": "Agent 团队",
	"agents.back": "返回对话",
	"agents.teams": "我的团队",
	"agents.teamName": "团队名称",
	"agents.teamDesc": "描述（可选）",
	"agents.create": "创建团队",
	"agents.noTeam": "还没有团队，先创建一个。",
	"agents.noDesc": "无描述",
	"agents.run": "发起任务",
	"agents.goal": "描述目标，例如：为登录页做一个可用性评审并给出改进清单",
	"agents.start": "开始运行",
	"agents.running": "团队运行中…",
	"agents.preview": "预览计划",
	"agents.planning": "拆解中…",
	"agents.planReady": "计划草案（确认后执行）",
	"agents.confirmRun": "确认并运行",
	"agents.noModel": "没有可用的对话模型，请联系管理员配置。",
	"agents.history": "运行记录",
	"agents.noRuns": "暂无运行记录。",
	"agents.details": "详情",
	"agents.collapse": "收起",
	"agents.final": "最终结论",
	"recharge.title": "充值中心",
	"recharge.balance": "当前余额",
	"recharge.redeem": "兑换码",
	"recharge.redeemPlaceholder": "输入兑换码",
	"recharge.redeemAction": "兑换",
	"recharge.plans": "套餐",
	"recharge.noPlans": "暂无套餐，请联系管理员配置。",
	"recharge.buy": "购买",
	"recharge.custom": "自定义金额",
	"recharge.createOrder": "创建订单",
	"recharge.orders": "订单记录",
	"recharge.noOrders": "暂无订单。",
	"recharge.adminOrders": "全部订单（管理员）",
	"recharge.confirmPaid": "确认到账",
	"recharge.pay": "去支付",
	"recharge.orderCreated": "订单已创建",
	"recharge.contactAdmin": "请联系管理员确认到账",
	"common.yuan": "元",
	"common.delete": "删除",
	"recharge.providerManual": "人工确认",
	"recharge.providerCrypto": "加密货币",
	"recharge.providerAlipay": "支付宝",
	"common.permanent": "永久",
	"common.days": "天",
} as const;

type Dict = Record<keyof typeof zh, string>;

const en: Dict = {
	"menu.settings": "Settings",
	"menu.workbench": "Workbench",
	"menu.workspaces": "Workspaces",
	"menu.skills": "Skills & Extensions",
	"menu.agents": "Agent Teams",
	"menu.devices": "Devices",
	"menu.recharge": "Billing",
	"menu.local": "Local Workspace",
	"menu.media": "Media",
	"menu.connect": "Connection",
	"menu.admin": "Admin",
	"menu.scan": "Scan",
	"menu.download": "Download App",
	"menu.signout": "Sign out",
	"menu.language": "Language",
	"menu.theme": "Theme",
	"menu.themeLight": "Light",
	"menu.themeDark": "Dark",
	"layout.newChat": "New chat",
	"layout.conversations": "Conversations",
	"layout.rename": "Rename",
	"layout.delete": "Delete",
	"layout.nav": "Navigation",
	"agents.title": "Agent Teams",
	"agents.back": "Back to chat",
	"agents.teams": "My teams",
	"agents.teamName": "Team name",
	"agents.teamDesc": "Description (optional)",
	"agents.create": "Create team",
	"agents.noTeam": "No teams yet. Create one to start.",
	"agents.noDesc": "No description",
	"agents.run": "Start a task",
	"agents.goal": "Describe the goal, e.g. review the sign-in page and list improvements",
	"agents.start": "Run team",
	"agents.running": "Team is running…",
	"agents.preview": "Preview plan",
	"agents.planning": "Planning…",
	"agents.planReady": "Draft plan (confirm to run)",
	"agents.confirmRun": "Confirm and run",
	"agents.noModel": "No chat model available. Ask an admin to configure one.",
	"agents.history": "Run history",
	"agents.noRuns": "No runs yet.",
	"agents.details": "Details",
	"agents.collapse": "Collapse",
	"agents.final": "Final result",
	"recharge.title": "Billing",
	"recharge.balance": "Balance",
	"recharge.redeem": "Redeem code",
	"recharge.redeemPlaceholder": "Enter a code",
	"recharge.redeemAction": "Redeem",
	"recharge.plans": "Plans",
	"recharge.noPlans": "No plans configured yet.",
	"recharge.buy": "Buy",
	"recharge.custom": "Custom amount",
	"recharge.createOrder": "Create order",
	"recharge.orders": "Orders",
	"recharge.noOrders": "No orders yet.",
	"recharge.adminOrders": "All orders (admin)",
	"recharge.confirmPaid": "Mark as paid",
	"recharge.pay": "Pay",
	"recharge.orderCreated": "Order created",
	"recharge.contactAdmin": "Contact an admin to confirm payment",
	"common.yuan": "CNY",
	"common.delete": "Delete",
	"recharge.providerManual": "Manual",
	"recharge.providerCrypto": "Crypto",
	"recharge.providerAlipay": "Alipay",
	"common.permanent": "Lifetime",
	"common.days": "days",
};

export type I18nKey = keyof Dict;

const dicts: Record<Lang, Dict> = { zh, en };

interface LangState {
	lang: Lang;
	setLang: (lang: Lang) => void;
	toggleLang: () => void;
}

export const useLangStore = create<LangState>()(
	persist(
		(set) => ({
			lang: "zh",
			setLang: (lang) => set({ lang }),
			toggleLang: () => set((s) => ({ lang: s.lang === "zh" ? "en" : "zh" })),
		}),
		{ name: "pika-lang" },
	),
);

export function useT() {
	const lang = useLangStore((s) => s.lang);
	return (key: I18nKey): string => dicts[lang][key] ?? key;
}
