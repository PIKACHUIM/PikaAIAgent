import { describe, expect, it } from "vitest";
import { computeCostMicros, estimateTokens } from "./pricing";

const model = {
	input_price_per_m_tokens: 2_000_000, // ¥2 / 1M tokens
	output_price_per_m_tokens: 8_000_000, // ¥8 / 1M tokens
	per_request_price: 200_000, // ¥0.2 / 次
};

describe("estimateTokens", () => {
	it("空文本为 0", () => {
		expect(estimateTokens("")).toBe(0);
	});

	it("纯英文按 4 字符 ≈ 1 token", () => {
		expect(estimateTokens("abcdefgh")).toBe(2);
	});

	it("中文按 1 字 ≈ 1 token", () => {
		expect(estimateTokens("你好世界")).toBe(4);
	});
});

describe("computeCostMicros", () => {
	it("按 token 计费：输入 1M + 输出 0.5M", () => {
		const cost = computeCostMicros(model, 1, {
			promptTokens: 1_000_000,
			completionTokens: 500_000,
		});
		expect(cost).toBe(2_000_000 + 4_000_000);
	});

	it("倍率生效", () => {
		const cost = computeCostMicros(model, 1.5, {
			promptTokens: 1_000_000,
			completionTokens: 0,
		});
		expect(cost).toBe(3_000_000);
	});

	it("按次计费忽略 token 用量", () => {
		const cost = computeCostMicros(
			model,
			2,
			{ promptTokens: 999_999, completionTokens: 999_999 },
			true,
		);
		expect(cost).toBe(400_000);
	});

	it("没有按次价格时回退到 token 计费", () => {
		const cost = computeCostMicros(
			{ ...model, per_request_price: null },
			1,
			{ promptTokens: 1_000_000, completionTokens: 0 },
			true,
		);
		expect(cost).toBe(2_000_000);
	});

	it("结果不为负", () => {
		const cost = computeCostMicros(model, 1, {
			promptTokens: 0,
			completionTokens: 0,
		});
		expect(cost).toBe(0);
	});
});
