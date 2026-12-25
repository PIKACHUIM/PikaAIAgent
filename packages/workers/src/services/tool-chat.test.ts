import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../env";
import { classifyTool, runToolChat } from "./tool-chat";
const { upstreamCall } = vi.hoisted(() => ({ upstreamCall: vi.fn() }));
vi.mock("./upstream", () => ({
	callUpstreamWithFailover: upstreamCall,
	toUpstreamError: vi.fn(async () => new Error("upstream error")),
}));

describe("tool chat budget preflight", () => {
	it("fails closed before calling upstream if the round budget check fails", async () => {
		upstreamCall.mockReset();
		const beforeRound = vi.fn(async () => { throw new Error("over budget"); });
		await expect(runToolChat({} as AppEnv, "m", [], [], 3, "write", [], { maxOutputTokens: 32, beforeRound })).rejects.toThrow("budget_preflight_rejected");
		expect(beforeRound).toHaveBeenCalledTimes(1);
		expect(upstreamCall).not.toHaveBeenCalled();
	});

	it("checks each loop round and forwards the server-selected output cap", async () => {
		const toolCall = { id: "t", type: "function" as const, function: { name: "missing", arguments: "{}" } };
		upstreamCall
			.mockReset()
			.mockResolvedValueOnce({ res: Response.json({ choices: [{ message: { tool_calls: [toolCall] } }] }), attempt: {} as never })
			.mockResolvedValueOnce({ res: Response.json({ choices: [{ message: { tool_calls: [toolCall] } }] }), attempt: {} as never })
			.mockResolvedValueOnce({ res: Response.json({ choices: [{ message: { content: "done" } }] }), attempt: {} as never });
		const beforeRound = vi.fn(async () => undefined);
		const result = await runToolChat({} as AppEnv, "m", [], [], 3, "write", [], { maxOutputTokens: 64, allowedChannelIds: ["approved"], beforeRound });
		expect(result.text).toBe("done");
		expect(beforeRound).toHaveBeenCalledTimes(3);
		for (const call of upstreamCall.mock.calls) {
			expect(call[2].allowedChannelIds).toEqual(["approved"]);
			expect((call[2].body as { max_tokens?: number }).max_tokens).toBe(64);
		}
	});
});

describe("classifyTool", () => {
	it("marks destructive operations", () => {
		expect(classifyTool("delete_file")).toBe("destructive");
		expect(classifyTool("db_query", "Drops the table when reset is true")).toBe("destructive");
		expect(classifyTool("shell_exec")).toBe("destructive");
	});

	it("marks write operations", () => {
		expect(classifyTool("create_issue")).toBe("write");
		expect(classifyTool("update_doc")).toBe("write");
		expect(classifyTool("send_message")).toBe("write");
	});

	it("defaults to read for lookups", () => {
		expect(classifyTool("list_files")).toBe("read");
		expect(classifyTool("get_weather", "Returns current weather")).toBe("read");
	});
});
