import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createZpayPayUrl, moneyToMicros, verifyZpaySign, zpaySign } from "./zpay";

const KEY = "test-secret-key";

function nodeSign(params: Record<string, string>, key: string): string {
	const query = Object.entries(params)
		.filter(([k]) => k !== "sign" && k !== "sign_type")
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([k, v]) => `${k}=${v}`)
		.join("&");
	return createHash("md5").update(`${query}${key}`).digest("hex");
}

describe("zpaySign", () => {
	it("sorts params and appends merchant key", () => {
		const params = { b: "2", a: "1", empty: "", sign: "ignored" };
		expect(zpaySign(params, KEY)).toBe(nodeSign({ a: "1", b: "2" }, KEY));
	});

	it("verifies case-insensitively and rejects tampering", () => {
		const params = { pid: "1001", money: "9.90", out_trade_no: "order_1" };
		const sign = zpaySign(params, KEY);
		expect(verifyZpaySign({ ...params, sign: sign.toUpperCase() }, KEY)).toBe(true);
		expect(verifyZpaySign({ ...params, money: "0.01", sign }, KEY)).toBe(false);
	});
});

describe("createZpayPayUrl", () => {
	it("includes signed params and formatted amount", () => {
		const url = new URL(
			createZpayPayUrl(
				{ pid: "1001", key: KEY, gateway: "https://pay.example.com/submit.php" },
				{
					orderId: "order_1",
					amountMicros: 9_900_000,
					name: "入门版",
					notifyUrl: "https://sahayi.test/api/payments/webhook/zpay",
				},
			),
		);
		expect(url.searchParams.get("money")).toBe("9.90");
		expect(url.searchParams.get("sign_type")).toBe("MD5");
		const params: Record<string, string> = {};
		for (const [k, v] of url.searchParams) params[k] = v;
		expect(verifyZpaySign(params, KEY)).toBe(true);
	});
});

describe("moneyToMicros", () => {
	it("converts two-decimal amounts", () => {
		expect(moneyToMicros("9.90")).toBe(9_900_000);
		expect(moneyToMicros("0.01")).toBe(10_000);
		expect(moneyToMicros("bad")).toBe(-1);
	});
});
