import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ProviderHttpError } from "../../../src/core/http/index.ts";
import { claudeQuota, fetchClaudeQuota } from "../../../src/families/anthropic/quota.ts";
import { ompUsageReport } from "../../../src/quotas/omp-usage.ts";
import type { QuotaFetchContext } from "../../../src/quotas/types.ts";
import usage from "../../fixtures/quotas/claude-usage.json";

const endpoint = "https://api.anthropic.com/api/oauth/usage?cedar_ember=1";
const now = 1_800_000_000_000;
let ctx: { -readonly [Key in keyof QuotaFetchContext]: QuotaFetchContext[Key] };
beforeEach(() => {
	ctx = {
		auth: async () => ({ token: "test-token", extra: {} }),
		fetch: async () => Response.json(usage),
		signal: new AbortController().signal,
		now: () => now,
	};
});
function respond(body: unknown, status = 200, headers?: Record<string, string>) {
	ctx.fetch = async () =>
		new Response(JSON.stringify(body), { status, ...(headers ? { headers } : {}) });
}
const fetchQuota = () => fetchClaudeQuota(ctx);

describe("Claude quota headers", () => {
	test("uses endpoint window identities and preserves separate overage limits", async () => {
		const snapshot = claudeQuota.headers?.(
			{
				"anthropic-ratelimit-unified-5h-utilization": "0.21",
				"anthropic-ratelimit-unified-5h-reset": "1792598400",
				"anthropic-ratelimit-unified-7d-utilization": "0.24",
				"anthropic-ratelimit-unified-7d-reset": "1792864800",
				"anthropic-ratelimit-unified-7d_oi-utilization": "0.6",
				"anthropic-ratelimit-unified-overage-utilization": "1.2",
			},
			now,
		);
		expect(snapshot).toMatchObject({ provider: "claude", fetchedAt: now, source: "headers" });
		const endpointWindows = (await fetchQuota()).windows.filter((w) => ["5h", "7d"].includes(w.id));
		expect(snapshot?.windows.slice(0, 2)).toEqual(
			endpointWindows.map((w, index) => ({
				...w,
				usedFraction: index === 0 ? 0.21 : 0.24,
				resetAtMs: index === 0 ? 1792598400000 : 1792864800000,
			})),
		);
		expect(snapshot?.windows.slice(2)).toMatchObject([
			{ id: "7d_oi", period: "7d", scope: "overage included", usedFraction: 0.6 },
			{ id: "overage", scope: "spend cap", usedFraction: 1 },
		]);
		// Line templates address `window-7d` by period alone; a second unscoped 7d window renders `?`.
		expect(snapshot?.windows.filter((w) => w.period === "7d" && !w.scope)).toHaveLength(1);
	});

	test.each([undefined, "", "invalid", "Infinity"])(
		"unknown utilization %s stays visible",
		(raw) => {
			expect(
				claudeQuota.headers?.(
					{
						"anthropic-ratelimit-unified-5h-reset": "1792598400",
						...(raw === undefined ? {} : { "anthropic-ratelimit-unified-5h-utilization": raw }),
					},
					now,
				)?.windows,
			).toMatchObject([{ id: "5h", usedFraction: undefined, resetAtMs: 1792598400000 }]);
		},
	);

	test("clamps negative fractions and leaves empty resets unknown", () => {
		expect(
			claudeQuota.headers?.(
				{
					"anthropic-ratelimit-unified-5h-utilization": "-0.2",
					"anthropic-ratelimit-unified-5h-reset": "",
				},
				now,
			)?.windows,
		).toMatchObject([{ id: "5h", usedFraction: 0, resetAtMs: undefined }]);
	});

	test.each([{ "content-type": "application/json" }, { "x-codex-primary-used-percent": "28" }])(
		"does not claim unrelated headers",
		(headers) => expect(claudeQuota.headers?.(headers, now)).toBeUndefined(),
	);
});

test("quota metadata and missing auth", async () => {
	expect(claudeQuota).toMatchObject({
		kind: "windows",
		shortLabel: "cl",
		parserVersion: 2,
		minPollMs: 300_000,
	});
	ctx.auth = async () => undefined;
	ctx.fetch = async () => {
		throw new Error("must not fetch");
	};
	expect(await claudeQuota.fetch(ctx)).toMatchObject({
		provider: "claude",
		fetchedAt: now,
		source: "endpoint",
		needsAuth: true,
		windows: [],
		error: expect.stringContaining("/login claude"),
	});
});
test.each(["different", "same", "missing", "retry-fails", "403"])(
	"401 replay: %s",
	async (scenario) => {
		let calls = 0;
		let authCalls = 0;
		ctx.auth = async () => {
			authCalls++;
			if (authCalls === 1 || scenario === "same") return { token: "test-token", extra: {} };
			return scenario === "missing" ? undefined : { token: "second-token", extra: {} };
		};
		ctx.fetch = async (_input, init) => {
			calls++;
			if (calls === 1) return new Response("", { status: scenario === "403" ? 403 : 401 });
			expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer second-token");
			return scenario === "retry-fails" ? new Response("", { status: 401 }) : Response.json(usage);
		};
		if (scenario === "different") expect((await fetchQuota()).windows).toHaveLength(3);
		else await expect(fetchQuota()).rejects.toBeInstanceOf(ProviderHttpError);
		expect(calls).toBe(scenario === "different" || scenario === "retry-fails" ? 2 : 1);
	},
);
test.each([
	{},
	{ account: { email: "private@example.test" } },
	{ limits: [{}] },
	{ extra_usage: {} },
])("unrecognized payload fails", async (body) => {
	respond(body);
	await expect(fetchQuota()).rejects.toThrow(endpoint);
	await expect(fetchQuota()).rejects.toThrow("missing");
});
test("missing normalized utilization remains unknown", async () => {
	respond({
		limits: [
			{ kind: "session", group: "session", severity: "normal", is_active: true, resets_at: null },
		],
	});
	expect((await fetchQuota()).windows[0]).toMatchObject({ id: "5h", usedFraction: undefined });
});
describe("Claude usage contract", () => {
	test("normalized limits replace legacy buckets in server order", async () => {
		respond(usage);
		const snapshot = await fetchQuota();
		expect(snapshot.windows.map((w) => w.id)).toEqual(["scoped:fable", "5h", "7d"]);
		expect(snapshot.windows[0]).toMatchObject({
			label: "7d Fable",
			scope: "Fable",
			period: "7d",
			usedFraction: 0.42,
			important: false,
		});
		expect(snapshot.windows[1]?.resetAtMs).toBe(Date.parse("2026-10-26T18:00:00Z"));
		expect(snapshot.windows[2]?.important).toBe(true);
	});
	test("usage request has a ten-second budget", async () => {
		const timeout = spyOn(AbortSignal, "timeout");
		try {
			respond(usage);
			await fetchQuota();
			expect(timeout).toHaveBeenCalledWith(10_000);
		} finally {
			timeout.mockRestore();
		}
	});
	test("plain GET refuses redirects and honors caller cancellation", async () => {
		const controller = new AbortController();
		ctx.fetch = async (input: string | URL | Request, init?: RequestInit) => {
			expect(input).toBe(endpoint);
			expect(init?.method).toBe("GET");
			expect(init?.redirect).toBe("error");
			expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-token");
			controller.abort();
			expect(init?.signal?.aborted).toBe(true);
			return Response.json(usage);
		};
		await fetchClaudeQuota({ ...ctx, signal: controller.signal });
	});
	test("open kinds, surface scopes, collisions and server importance", async () => {
		const row = {
			kind: "weekly_scoped",
			group: "weekly",
			severity: "normal",
			percent: 15,
			resets_at: null,
			is_active: false,
		};
		respond({
			limits: [
				{ ...row, scope: { surface: { display_name: "Workbench" } } },
				{ ...row, scope: { model: { display_name: "Workbench" } }, is_active: true, percent: 150 },
				{
					...row,
					kind: "future",
					group: "daily",
					severity: "warning",
					scope: { model: { display_name: "Fable" } },
					percent: -10,
				},
				null,
				{},
				{ ...row, percent: null },
				{ ...row, kind: 3 },
				{ ...row, group: null },
				{ ...row, severity: null },
				{ ...row, is_active: "yes" },
				{ ...row, resets_at: 3 },
			],
			five_hour: { utilization: 80 },
		});
		const { windows } = await fetchQuota();
		expect(windows.map((w) => w.id)).toEqual([
			"scoped:workbench",
			"scoped:workbench:1",
			"future:daily",
			"scoped:scoped",
		]);
		expect(windows.map((w) => w.usedFraction)).toEqual([0.15, 1, 0, undefined]);
		expect(windows.map((w) => w.important)).toEqual([false, true, true, false]);
		expect(windows[2]).toMatchObject({ label: "future daily Fable", period: undefined });
	});
	test("scoped rows without a display name retain a generic scoped window", async () => {
		respond({
			limits: [
				{
					kind: "weekly_scoped",
					group: "weekly",
					severity: "normal",
					percent: 10,
					resets_at: null,
					is_active: false,
					scope: null,
				},
			],
		});
		expect((await fetchQuota()).windows[0]).toMatchObject({
			id: "scoped:scoped",
			label: "7d Scoped",
			scope: "Scoped",
			usedFraction: 0.1,
		});
	});
	test("unknown limit kinds need no scope or known group", async () => {
		respond({
			limits: [
				{
					kind: "future",
					group: "custom",
					severity: "normal",
					percent: 10,
					resets_at: null,
					is_active: false,
					scope: null,
				},
			],
		});
		expect((await fetchQuota()).windows[0]).toMatchObject({
			id: "future:custom",
			label: "future custom",
			scope: undefined,
			period: undefined,
			important: false,
		});
	});
	test("invalid JSON has contextual recovery instructions", async () => {
		ctx.fetch = async (_input: string | URL | Request) => new Response("{");
		await expect(fetchQuota()).rejects.toThrow(
			`Claude usage (GET ${endpoint}) returned HTTP 200 with invalid quota JSON; retry`,
		);
	});
	test.each([undefined, []])("legacy fallback when limits are %j", async (limits) => {
		respond({
			limits,
			five_hour: { utilization: 0 },
			seven_day: { utilization: 25 },
			seven_day_opus: { utilization: 40 },
			seven_day_sonnet: { utilization: 50 },
			seven_day_oauth_apps: { utilization: 60 },
		});
		const { windows } = await fetchQuota();
		expect(windows.map((w) => w.id)).toEqual([
			"5h",
			"7d",
			"scoped:opus",
			"scoped:sonnet",
			"scoped:oauth apps",
		]);
		expect(windows.map((w) => w.usedFraction)).toEqual([0, 0.25, 0.4, 0.5, 0.6]);
		expect(windows[0]?.resetAtMs).toBeUndefined();
	});
	test("invalid legacy values and non-cap objects do not invent usage", async () => {
		respond({
			five_hour: { utilization: null },
			seven_day: [],
			seven_day_opus: { utilization: "20" },
			unrelated: { utilization: 40 },
		});
		expect((await fetchQuota()).windows.map((w) => w.usedFraction)).toEqual([undefined, undefined]);
	});
	test("typed dollar caps use provider labels and dollar amounts", async () => {
		respond({
			wattle_ember: { label: "Team budget", utilization: 95, used_dollars: 9.5, limit_dollars: 10 },
			iguana_necktie: { utilization: 10, limit_dollars: 20 },
			invalid: { utilization: 30, limit_dollars: "10" },
			unknown: { limit_dollars: 20, utilization: null },
		});
		const { windows } = await fetchQuota();
		expect(windows[0]).toMatchObject({
			id: "wattle_ember",
			label: "Team budget",
			valueText: "$9.50 / $10",
			usedFraction: 0.95,
			important: true,
		});
		expect(windows[1]).toMatchObject({ label: "$20 cap", valueText: undefined, important: false });
		expect(windows).toHaveLength(3);
		expect(windows[2]?.usedFraction).toBeUndefined();
	});
	test.each([null, 0, -1, "1000"])("extra usage skips invalid cap %j", async (monthly_limit) => {
		respond({ extra_usage: { is_enabled: true, monthly_limit, used_credits: 0 } });
		expect((await fetchQuota()).windows).toEqual([]);
	});
	test("extra usage uses minor units with currency", async () => {
		respond({
			extra_usage: { is_enabled: true, monthly_limit: 1000, used_credits: 250, currency: "EUR" },
		});
		expect((await fetchQuota()).windows[0]).toMatchObject({
			usedFraction: 0.25,
			valueText: "EUR 2.50 / EUR 10.00",
		});
		respond({ extra_usage: { is_enabled: true, monthly_limit: 1000, used_credits: 0 } });
		expect((await fetchQuota()).windows[0]).toMatchObject({
			usedFraction: 0,
			valueText: "$0.00 / $10.00",
		});
	});
	test("null extra usage uses percent without inventing spent money", async () => {
		respond({
			extra_usage: { is_enabled: true, monthly_limit: 1000, used_credits: null, utilization: 42 },
		});
		expect((await fetchQuota()).windows[0]).toMatchObject({
			usedFraction: 0.42,
			valueText: undefined,
		});
		for (const extra_usage of [
			{ is_enabled: false, monthly_limit: 1000, used_credits: 200 },
			{ is_enabled: true, monthly_limit: 1000, used_credits: null, utilization: null },
		]) {
			respond({ extra_usage });
			expect((await fetchQuota()).windows.map((w) => w.usedFraction)).toEqual(
				extra_usage.is_enabled ? [undefined] : [],
			);
		}
	});
	test.each([401, 403, 429, 500])(
		"HTTP %i is a contextual typed error without retries",
		async (status) => {
			let calls = 0;
			ctx.fetch = async (_input: string | URL | Request) => {
				calls++;
				return new Response("", { status, headers: { "Retry-After": "120" } });
			};
			try {
				await fetchQuota();
				throw new Error("expected failure");
			} catch (error) {
				expect(error).toBeInstanceOf(ProviderHttpError);
				if (!(error instanceof ProviderHttpError)) throw error;
				expect(error.status).toBe(status);
				expect(error.retryAfterMs).toBe(120000);
				expect(error.message).toContain(endpoint);
				expect(error.message).toContain("Claude");
				expect(error.message).toContain(String(status));
				expect(error.message).toContain(
					status === 401 ? "/login" : status === 403 || status === 429 ? "rate limited" : "retry",
				);
			}
			expect(calls).toBe(1);
		},
	);
	test("404 is a typed HTTP failure", async () => {
		respond({}, 404);
		await expect(fetchQuota()).rejects.toBeInstanceOf(ProviderHttpError);
	});
	test.each([null, [], "bad"])("malformed body %j is an explicit parse failure", async (body) => {
		respond(body);
		await expect(fetchQuota()).rejects.toThrow("invalid quota JSON");
	});
});

test("a malformed cedar_ember block leaves the reset count unknown and keeps windows", async () => {
	const { parseClaudeQuota } = await import("../../../src/families/anthropic/quota.ts");
	const snapshot = parseClaudeQuota({ ...usage, cedar_ember: { grants: "bad" } }, now);
	expect(snapshot.windows.length).toBeGreaterThan(0);
	expect(snapshot.resetCredits).toBeUndefined();
});

describe("Claude ompWindowScopes", () => {
	const modelIds = [
		"claude-fable-5-1",
		"claude-fable-5-2",
		"claude-opus-5-5",
		"claude-sonnet-5-5",
		"claude-haiku-5-5",
	];
	const remainingFor = (
		limits: readonly {
			readonly scope: { readonly modelId?: string };
			readonly amount: { readonly usedFraction?: number };
		}[],
		modelId: string,
	) => {
		const used = limits
			.filter((limit) => limit.scope.modelId === undefined || limit.scope.modelId === modelId)
			.map((limit) => limit.amount.usedFraction)
			.filter((value): value is number => value !== undefined);
		return used.length === 0 ? undefined : Math.max(0, 1 - Math.max(...used));
	};

	test("scopes Fable to Fable model IDs and drops duplicate 7d_oi so Opus keeps 7d headroom", () => {
		const report = ompUsageReport(
			{
				provider: "claude",
				fetchedAt: now,
				source: "endpoint",
				windows: [
					{ id: "7d", shortLabel: "7d", label: "7d weekly", period: "7d", usedFraction: 0.78 },
					{
						id: "scoped:fable",
						shortLabel: "fab",
						label: "7d Fable",
						period: "7d",
						scope: "Fable",
						usedFraction: 0.98,
					},
					{
						id: "7d_oi",
						shortLabel: "7d_oi",
						label: "7d overage included",
						period: "7d",
						scope: "overage included",
						usedFraction: 0.99,
					},
				],
			},
			{ ompWindowScopes: claudeQuota.ompWindowScopes, modelIds },
		);
		const limits = report?.limits ?? [];
		expect(limits.map((limit) => ({ id: limit.id, scope: limit.scope }))).toEqual([
			{ id: "claude:7d", scope: { provider: "claude", windowId: "7d", shared: true } },
			{
				id: "claude:7d:fable:claude-fable-5-1",
				scope: { provider: "claude", windowId: "7d", tier: "fable", modelId: "claude-fable-5-1" },
			},
			{
				id: "claude:7d:fable:claude-fable-5-2",
				scope: { provider: "claude", windowId: "7d", tier: "fable", modelId: "claude-fable-5-2" },
			},
		]);
		expect(remainingFor(limits, "claude-opus-5-5")).toBeCloseTo(0.22);
		expect(remainingFor(limits, "claude-sonnet-5-5")).toBeCloseTo(0.22);
		expect(remainingFor(limits, "claude-haiku-5-5")).toBeCloseTo(0.22);
		expect(remainingFor(limits, "claude-fable-5-2")).toBeCloseTo(0.02);
	});

	test("scopes headers-only 7d_oi to Fable models and omits tier windows when model list is empty", () => {
		const headersOnly = {
			provider: "claude",
			fetchedAt: now,
			source: "headers" as const,
			windows: [
				{ id: "7d", shortLabel: "7d", label: "7d weekly", period: "7d", usedFraction: 0.78 },
				{
					id: "7d_oi",
					shortLabel: "7d_oi",
					label: "7d overage included",
					period: "7d",
					scope: "overage included",
					usedFraction: 0.99,
				},
			],
		};
		const withModels = ompUsageReport(headersOnly, {
			ompWindowScopes: claudeQuota.ompWindowScopes,
			modelIds,
		});
		expect(withModels?.limits.map((limit) => limit.id)).toEqual([
			"claude:7d",
			"claude:7d:fable:claude-fable-5-1",
			"claude:7d:fable:claude-fable-5-2",
		]);
		const withoutModels = ompUsageReport(headersOnly, {
			ompWindowScopes: claudeQuota.ompWindowScopes,
			modelIds: [],
		});
		expect(withoutModels?.limits.map((limit) => limit.id)).toEqual(["claude:7d"]);
	});
});
