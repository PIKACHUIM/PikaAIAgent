import { describe, expect, it } from "vitest";
import { parsePgInt8 } from "./index";

describe("PostgreSQL BIGINT JSON contract", () => {
	it("preserves numeric balances, limits and zero-valued flags", () => {
		expect(["0", "1", "-1000000", "9007199254740991"].map(parsePgInt8)).toEqual([0, 1, -1000000, Number.MAX_SAFE_INTEGER]);
	});
	it("rejects amounts that would be rounded", () => {
		expect(() => parsePgInt8("9007199254740993")).toThrow(RangeError);
	});
});
