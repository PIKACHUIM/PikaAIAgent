import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { md5Hex } from "./md5";

describe("md5Hex", () => {
	it("matches known vectors", () => {
		expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
		expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
	});

	it("matches node crypto for assorted inputs", () => {
		const samples = [
			"a",
			"message digest",
			"abcdefghijklmnopqrstuvwxyz",
			"中文签名参数",
			"x".repeat(1000),
			JSON.stringify({ pid: "1001", money: "9.90", name: "套餐" }),
		];
		for (const text of samples) {
			expect(md5Hex(text)).toBe(createHash("md5").update(text, "utf8").digest("hex"));
		}
	});
});
