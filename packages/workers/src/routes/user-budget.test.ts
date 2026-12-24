import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../env";

const mocks = vi.hoisted(() => ({ modelLookup: vi.fn(), preview: vi.fn() }));
vi.mock("../middleware/auth", () => ({
	repo: () => ({ models: { findByName: mocks.modelLookup } }),
	requireAuth: async (c: any, next: () => Promise<void>) => {
		c.set("user", { id: "u1", role: "user", group_id: null, balance_micros: 10_000 });
		c.set("apiKeyId", "key-1");
		await next();
	},
	requireAdmin: async (_c: any, next: () => Promise<void>) => next(),
}));
vi.mock("../services/billing", () => ({ getRateMultiplier: vi.fn(async () => 1.5) }));
vi.mock("../services/budget", () => ({ previewCost: mocks.preview }));

import { userRoutes } from "./user";

const env = {} as AppEnv;

it("serves authenticated real model pricing at POST /cost-preview", async () => {
	const model = {
		id: "db-model",
		name: "trusted-model",
		channel_id: "provider-from-db",
		enabled: 1,
	};
	mocks.modelLookup.mockResolvedValue(model);
	mocks.preview.mockResolvedValue({
		model: "trusted-model",
		provider: "provider-from-db",
		input_tokens: 2,
		output_tokens: 128,
		min_micros: 3,
		max_micros: 7,
		remaining_micros: 100,
		decision: "allow",
		reason: null,
		limits: [],
	});
	const response = await userRoutes.request(
		"/cost-preview",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ model: "trusted-model", message: "hello", max_output_tokens: 128, workspace_id: "w1", session_id: "s1" }),
		},
		env,
	);
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({
		min_micros: 3,
		max_micros: 7,
		remaining_micros: 100,
		decision: "allow",
		limits: [],
	});
	expect(mocks.modelLookup).toHaveBeenCalledWith("trusted-model");
	expect(mocks.preview).toHaveBeenCalledWith(env, expect.objectContaining({
		model,
		message: "hello",
		maxOutputTokens: 128,
		workspaceId: "w1",
		sessionId: "s1",
		apiKeyId: "key-1",
		baseMultiplier: 1.5,
	}));
});
