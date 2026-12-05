import {
	type RouteConfig,
	index,
	layout,
	route,
} from "@react-router/dev/routes";

export default [
	layout("routes/layout.tsx", [
		index("routes/home.tsx", { id: "home" }),
		route("chat/:id", "routes/home.tsx", { id: "chat" }),
		route("settings", "routes/settings.tsx"),
		route("admin", "routes/admin.tsx"),
		route("connect", "routes/connect.tsx"),
		route("media", "routes/media.tsx"),
		route("skills", "routes/skills.tsx"),
		route("workspaces", "routes/workspaces.tsx"),
		route("workbench", "routes/workbench.tsx"),
		route("agents", "routes/agents.tsx"),
		route("devices", "routes/devices.tsx"),
		route("recharge", "routes/recharge.tsx"),
		route("local", "routes/local.tsx"),
	]),
	route("signin", "routes/signin.tsx"),
	route("qr", "routes/qr.tsx"),
	route("setup", "routes/setup.tsx"),
	route("signup", "routes/signup.tsx"),
	route("reset-password", "routes/reset-password.tsx"),
	route("account-verify", "routes/account-verify.tsx"),
] satisfies RouteConfig;
