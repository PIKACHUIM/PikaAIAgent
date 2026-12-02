/**
 * 桌面端本地工作区（Tauri 专用）
 */

import { invoke } from "@tauri-apps/api/core";

export interface LocalEntry {
	name: string;
	path: string;
	is_dir: boolean;
	size: number;
}

export interface LocalCommandResult {
	code: number;
	stdout: string;
	stderr: string;
}

export function isTauri(): boolean {
	return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 用系统浏览器打开链接：桌面端走 Rust 命令，网页端走新标签页 */
export async function openExternal(url: string): Promise<void> {
	const trimmed = url.trim();
	if (!trimmed) return;
	if (isTauri()) {
		await invoke<void>("open_external", { url: trimmed });
		return;
	}
	window.open(trimmed, "_blank", "noopener,noreferrer");
}

export const localAgent = {
	root: () => invoke<string>("local_workspace_root"),
	list: (path: string) => invoke<LocalEntry[]>("local_list_dir", { path }),
	read: (path: string) => invoke<string>("local_read_file", { path }),
	write: (path: string, content: string) =>
		invoke<void>("local_write_file", { path, content }),
	run: (program: string, args: string[], cwd: string) =>
		invoke<LocalCommandResult>("local_run_command", { program, args, cwd }),
	shell: (command: string, cwd: string) =>
		invoke<LocalCommandResult>("local_run_shell", { command, cwd }),
	worktree: (name: string) => invoke<string>("local_git_worktree", { name }),
};

export function parentPath(path: string): string {
	const clean = path.replace(/\/+$/, "");
	const idx = clean.lastIndexOf("/");
	return idx <= 0 ? "" : clean.slice(0, idx);
}
