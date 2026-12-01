import { describe, expect, it } from "vitest";
import { classifyTool } from "./tool-chat";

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
