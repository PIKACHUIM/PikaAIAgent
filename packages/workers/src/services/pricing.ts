/**
 * 纯函数计费计算（供服务层与单元测试共用）
 */

export interface UsageInput {
	promptTokens: number;
	completionTokens: number;
}

const MICROS_PER_UNIT = 1_000_000;

/** 粗略估算 token：CJK 按 1 字 ≈ 1 token，其它 4 字符 ≈ 1 token */
export function estimateTokens(text: string): number {
	if (!text) return 0;
	const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
	const others = text.length - cjk;
	return cjk + Math.ceil(others / 4);
}

export interface PricingModel {
	input_price_per_m_tokens: number;
	output_price_per_m_tokens: number;
	per_request_price: number | null;
}

/** 计算费用（微元，四舍五入到整数） */
export function computeCostMicros(
	model: PricingModel,
	multiplier: number,
	usage: UsageInput,
	isPerRequest = false,
): number {
	let micros: number;
	if (isPerRequest && model.per_request_price != null) {
		micros = model.per_request_price;
	} else {
		micros =
			(usage.promptTokens * model.input_price_per_m_tokens +
				usage.completionTokens * model.output_price_per_m_tokens) /
			MICROS_PER_UNIT;
	}
	return Math.max(0, Math.round(micros * multiplier));
}
