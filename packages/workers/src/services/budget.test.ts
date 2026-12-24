import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { BudgetLimit, BudgetUsage, Model, User } from "../db/types";
import { evaluateBudgetDecision, normalizedMaxOutput } from "./budget";

const user = { id: "u1", role: "user" } as User;
const model = {
	name: "model-a",
	channel_id: "provider-a",
	enabled: 1,
	input_price_per_m_tokens: 1_000_000,
	output_price_per_m_tokens: 2_000_000,
	per_request_price: null,
} as Model;
const request = {
	requestId: "r1",
	user,
	model,
	promptTokens: 10,
	maxOutputTokens: 20,
	apiKeyId: "k1",
	workspaceId: "w1",
	sessionId: "s1",
};

function limit(patch: Partial<BudgetLimit>): BudgetLimit {
	return {
		id: "l1",
		scope: "user",
		subject_id: "u1",
		model: null,
		limit_micros: null,
		max_request_micros: null,
		max_requests: null,
		max_tokens: null,
		max_concurrency: null,
		window_seconds: null,
		rate_multiplier: 1,
		allowed_models: null,
		allowed_providers: null,
		revision: "v1",
		updated_by: "admin",
		updated_at: "now",
		...patch,
	};
}

function usage(patch: Partial<BudgetUsage>): BudgetUsage {
	return {
		request_id: "r0",
		lease: "lease",
		user_id: "u1",
		api_key_id: "k1",
		model: "model-a",
		workspace_id: "w1",
		session_id: "s1",
		cost_micros: 25,
		tokens: 4,
		at_ms: Date.now(),
		expires_ms: null,
		allowed: 1,
		funded: 1,
		valid_context: 1,
		...patch,
	};
}

describe("budget policy preview", () => {
	it("applies the D1 schema migration and fails closed on rejected reservations", () => {
		const db = new DatabaseSync(":memory:");
		try {
			for (const file of ["0001_init.sql", "0014_billing_settlement.sql", "0016_budgets.sql"]) {
				db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
			}
			const conversationColumns = db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>;
			const receiptColumns = db.prepare("PRAGMA table_info(billing_receipts)").all() as Array<{ name: string }>;
			expect(conversationColumns.some((column) => column.name === "workspace_id")).toBe(true);
			expect(receiptColumns.some((column) => column.name === "budget_funded")).toBe(true);
			expect(() => db.prepare("INSERT INTO budget_usage (request_id,lease,user_id,model,cost_micros,tokens,at_ms,allowed,funded,valid_context) VALUES ('r','l','u','m',1,1,1,0,1,1)").run()).toThrow(/budget_allowed/);
		} finally {
			db.close();
		}
	});
	it("calculates remaining budget and rejects estimated spend above it", () => {
		const decision = evaluateBudgetDecision([limit({ limit_micros: 30 })], [usage({ cost_micros: 20 })], request, 11);
		expect(decision).toMatchObject({ decision: "reject", reason: "user 预算不足", remaining_micros: 10 });
	});

	it("applies per-request, rolling request, token, concurrency, model and provider restrictions", () => {
		const policy = limit({
			max_request_micros: 10,
			max_requests: 1,
			max_tokens: 20,
			max_concurrency: 1,
			window_seconds: 3600,
			allowed_models: '["other"]',
			allowed_providers: '["provider-b"]',
		});
		const decision = evaluateBudgetDecision([policy], [usage({ expires_ms: Date.now() + 60_000 })], request, 11);
		expect(decision.decision).toBe("reject");
		expect(decision.reason).toBe("user 单次成本超过上限");
		expect(decision.limits).toHaveLength(1);
	});

	it("ignores usage outside the configured time window and accepts within limits", () => {
		const decision = evaluateBudgetDecision(
			[limit({ limit_micros: 100, max_requests: 1, max_tokens: 100, max_concurrency: 1, window_seconds: 60 })],
			[usage({ at_ms: Date.now() - 120_000, cost_micros: 1000, tokens: 1000, expires_ms: null })],
			request,
			50,
		);
		expect(decision).toMatchObject({ decision: "allow", remaining_micros: 100 });
	});

	it("treats session API-key scope independently and estimates output cap safely", () => {
		expect(evaluateBudgetDecision([limit({ scope: "api_key_model", subject_id: "k1:model-a", limit_micros: 1 })], [], request, 2).decision).toBe("reject");
		expect(normalizedMaxOutput(undefined)).toBe(4096);
		expect(normalizedMaxOutput(128)).toBe(128);
		expect(() => normalizedMaxOutput(0)).toThrow();
		expect(() => normalizedMaxOutput(16_385)).toThrow();
	});
});
