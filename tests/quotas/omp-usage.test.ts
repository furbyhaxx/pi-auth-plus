import { describe, expect, test } from "bun:test";
import { ompUsageReport } from "../../src/quotas/omp-usage.ts";

describe("quotas/omp-usage", () => {
	test("windows keep their period, reset and used fraction; unknown stays unknown", () => {
		const report = ompUsageReport({
			provider: "antigravity",
			fetchedAt: 5,
			source: "endpoint",
			tier: "pro",
			windows: [
				{
					id: "gemini-weekly",
					shortLabel: "gem",
					label: "Gemini Models (7d)",
					usedFraction: 0.85,
					resetAtMs: 99,
					period: "7d",
				},
				{ id: "third-party", shortLabel: "3p", label: "Third party" },
			],
		});
		expect(report).toEqual({
			provider: "antigravity",
			fetchedAt: 5,
			metadata: { subscriptionPlan: "pro" },
			limits: [
				{
					id: "antigravity:gemini-weekly",
					label: "Gemini Models (7d)",
					scope: { provider: "antigravity", windowId: "gemini-weekly" },
					window: { id: "7d", label: "7d", durationMs: 604_800_000, resetsAt: 99 },
					amount: { unit: "percent", usedFraction: 0.85, remainingFraction: 0.15000000000000002 },
					status: "warning",
				},
				{
					id: "antigravity:third-party",
					label: "Third party",
					scope: { provider: "antigravity", windowId: "third-party" },
					window: { id: "third-party", label: "Third party" },
					amount: { unit: "percent" },
					status: "unknown",
				},
			],
		});
	});

	test("a spent dollar balance reads as exhausted usd credits", () => {
		const report = ompUsageReport({
			provider: "openrouter",
			fetchedAt: 1,
			source: "endpoint",
			credits: { currency: "$", remaining: 0, total: 10, used: 10, detailText: "mo $10" },
			windows: [],
		});
		expect(report?.limits).toEqual([
			{
				id: "openrouter:credits",
				label: "Credits",
				scope: { provider: "openrouter" },
				amount: { unit: "usd", used: 10, limit: 10, remaining: 0, usedFraction: 1 },
				status: "exhausted",
				notes: ["mo $10"],
			},
		]);
	});

	test("a snapshot without data gives omp nothing to cache", () => {
		expect(
			ompUsageReport({
				provider: "claude",
				fetchedAt: 1,
				source: "endpoint",
				windows: [],
				needsAuth: true,
				error: "no credential",
			}),
		).toBeNull();
	});

	test("ompWindowScopes can expand a window to model scopes or omit it", () => {
		const report = ompUsageReport(
			{
				provider: "demo",
				fetchedAt: 10,
				source: "endpoint",
				windows: [
					{
						id: "7d",
						shortLabel: "7d",
						label: "7d weekly",
						usedFraction: 0.78,
						period: "7d",
					},
					{
						id: "scoped:fast",
						shortLabel: "fst",
						label: "7d Fast",
						usedFraction: 0.98,
						period: "7d",
						scope: "Fast",
					},
					{
						id: "alias",
						shortLabel: "ali",
						label: "alias",
						usedFraction: 0.99,
						period: "7d",
					},
				],
			},
			{
				modelIds: ["demo-fast-1", "demo-base-1"],
				ompWindowScopes: (window, _snapshot, modelIds) => {
					if (window.id === "7d") return [{ windowId: "7d", shared: true }];
					if (window.id === "alias") return [];
					return modelIds
						.filter((id) => id.includes("fast"))
						.map((modelId) => ({
							id: `demo:7d:fast:${modelId}`,
							label: `${window.label} (${modelId})`,
							windowId: "7d",
							tier: "fast",
							modelId,
						}));
				},
			},
		);
		expect(report?.limits.map((limit) => ({ id: limit.id, scope: limit.scope }))).toEqual([
			{ id: "demo:7d", scope: { provider: "demo", windowId: "7d", shared: true } },
			{
				id: "demo:7d:fast:demo-fast-1",
				scope: { provider: "demo", windowId: "7d", tier: "fast", modelId: "demo-fast-1" },
			},
		]);
	});
});
