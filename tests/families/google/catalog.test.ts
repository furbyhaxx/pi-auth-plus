import { describe, expect, test } from "bun:test";
import type { ModelsPublication, RefreshModelsContext } from "@earendil-works/pi-ai";
import fixture from "../../../assets/antigravity/models.json";
import {
	AntigravityCatalogError,
	bundledModels,
	CATALOG_TTL_MS,
	CATALOG_URL,
	type CatalogDeps,
	parseCatalog,
	refreshCatalog,
} from "../../../src/families/google/catalog.ts";
import { decodeLevel } from "../../../src/families/google/levels.ts";
import fixture1515 from "../../../tests/fixtures/antigravity/models-1.5.15.json";

const now = 1_800_000_000_000;
const credential = {
	type: "oauth",
	access: "test-access",
	refresh: "test-refresh",
	expires: now,
} as const;

function context(overrides: Partial<RefreshModelsContext> = {}) {
	const publications: ModelsPublication[] = [];
	const ctx: RefreshModelsContext = {
		allowNetwork: false,
		signal: new AbortController().signal,
		publish: async (publication) => {
			publications.push(publication);
			return true;
		},
		...overrides,
	};
	return { ctx, publications };
}

function deps(overrides: Partial<CatalogDeps> = {}): CatalogDeps {
	return {
		now: () => now,
		headers: () => ({ "User-Agent": "test-cli" }),
		project: async () => "test-project",
		fetch: async () => {
			throw new Error("unexpected fetch");
		},
		...overrides,
	};
}

describe("families/google/catalog", () => {
	test("groups only offered agent models in catalog order and maps every wire level", () => {
		const models = parseCatalog(fixture);
		expect(models.map((model) => model.id)).toEqual([
			"gemini-4-neon",
			"gemini-4-carbon",
			"gemini-4-hydrogen",
			"claude-opus-5-5",
			"claude-sonnet-5-5",
		]);
		const enums: Record<string, Partial<Record<"low" | "medium" | "high" | "xhigh", string>>> = {
			"gemini-4-neon": { low: "M534", medium: "M533", high: "M532", xhigh: "M535" },
			"gemini-4-carbon": { low: "M438", medium: "M437", high: "M427" },
			"gemini-4-hydrogen": { low: "M527", medium: "M526", high: "M525", xhigh: "M528" },
			"claude-opus-5-5": { low: "M400", medium: "M401", high: "M402" },
			"claude-sonnet-5-5": { low: "M403", medium: "M404", high: "M405" },
		};
		for (const model of models) {
			const isClaude = model.id.startsWith("claude-");
			expect(model).toMatchObject({
				provider: "antigravity",
				api: "google-generative-ai",
				baseUrl: "https://daily-cloudcode-pa.googleapis.com",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: isClaude ? 1000000 : 1048576,
				maxTokens: isClaude ? 128000 : 262144,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			});
			expect(model.name).not.toMatch(/\((Low|Medium|High|XHigh)\)/);
			expect(model.thinkingLevelMap?.off).toBeNull();
			expect(model.thinkingLevelMap?.minimal).toBeNull();
			expect(model.thinkingLevelMap).not.toHaveProperty("max");
			const expected = enums[model.id];
			for (const effort of ["low", "medium", "high", "xhigh"] as const) {
				const encoded = model.thinkingLevelMap?.[effort];
				const placeholder = expected?.[effort];
				if (!placeholder) {
					expect(encoded).toBeNull();
					continue;
				}
				if (typeof encoded !== "string")
					throw new Error(`missing encoded level ${model.id}:${effort}`);
				const level = ({ low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "XHIGH" } as const)[
					effort
				];
				expect(decodeLevel(encoded)).toEqual({
					id: `${model.id}-${effort}`,
					modelEnum: `MODEL_PLACEHOLDER_${placeholder}`,
					thinking: { kind: isClaude ? "adaptive" : "level", level },
				});
			}
		}
		expect(bundledModels()).toEqual(models);
	});

	test("rejects malformed envelopes and skips unusable rows while taking conservative limits", () => {
		for (const payload of [
			null,
			[],
			{},
			{ models: [], agentModelSorts: [] },
			{ models: {}, agentModelSorts: [{}] },
		]) {
			expect(() => parseCatalog(payload)).toThrow(AntigravityCatalogError);
		}
		const row = fixture.models["gemini-4-carbon-low"];
		const models = parseCatalog({
			models: {
				"family-low": row,
				"family-high": { ...row, maxTokens: 100, maxOutputTokens: 10 },
				"bad-medium": { ...row, maxTokens: 0 },
				"bad-low": { ...row, model: "" },
				"bad-high": { ...row, thinkingLevel: 7, thinkingBudget: -2 },
				"disabled-low": { ...row, disabled: true },
				"unknown-medium": null,
			},
			agentModelSorts: [
				{
					groups: [
						{
							modelIds: [
								"family-low",
								"family-high",
								"bad-medium",
								"bad-low",
								"bad-high",
								"disabled-low",
								"unknown-medium",
								"missing-medium",
							],
						},
					],
				},
			],
		});
		expect(models).toHaveLength(1);
		expect(models[0]).toMatchObject({ id: "family", contextWindow: 100, maxTokens: 10 });
	});

	test("the live 1.5.15 catalogue yields four levels for Hydrogen and Neon", () => {
		const models = parseCatalog(fixture1515);
		const byId = new Map(models.map((model) => [model.id, model]));
		for (const family of ["gemini-4-hydrogen", "gemini-4-neon"]) {
			const map = byId.get(family)?.thinkingLevelMap;
			const xhigh = map?.xhigh;
			if (typeof xhigh !== "string") throw new Error(`missing ${family} xhigh`);
			expect(decodeLevel(xhigh)).toMatchObject({
				id: `${family}-xhigh`,
				thinking: { level: "XHIGH" },
			});
		}
		expect(byId.get("gemini-4-argon")?.thinkingLevelMap?.xhigh).toBeNull();
		expect(byId.has("gemini-4-carbon")).toBe(false);
	});

	test("a four-level family keeps xhigh as its own catalog level", () => {
		const row = fixture.models["gemini-4-carbon-low"];
		const models = parseCatalog({
			models: {
				"family-low": { ...row, thinkingLevel: 1 },
				"family-medium": { ...row, thinkingLevel: 2 },
				"family-high": { ...row, thinkingLevel: 3 },
				"family-xhigh": { ...row, thinkingLevel: 100 },
			},
			agentModelSorts: [
				{
					groups: [
						{
							modelIds: ["family-low", "family-medium", "family-high", "family-xhigh"],
						},
					],
				},
			],
		});
		expect(models).toHaveLength(1);
		const map = models[0]?.thinkingLevelMap;
		expect(map?.low && decodeLevel(map.low)).toMatchObject({ thinking: { level: "LOW" } });
		expect(map?.xhigh && decodeLevel(map.xhigh)).toMatchObject({
			id: "family-xhigh",
			thinking: { level: "XHIGH" },
		});
	});

	test("offline and missing OAuth credentials restore without side effects", async () => {
		const models = bundledModels();
		for (const overrides of [
			{ stored: { models }, credential },
			{ allowNetwork: true, stored: { models } },
			{ allowNetwork: true, credential: { type: "api_key", key: "test" } as const },
		]) {
			const { ctx, publications } = context(overrides);
			expect(await refreshCatalog(ctx, deps())).toEqual(models);
			expect(publications).toEqual([]);
		}
		expect(await refreshCatalog(context().ctx, deps())).toEqual(models);
		const initial = models[0];
		if (!initial) throw new Error("missing fixture model");
		const stored = { ...initial, id: "stored-model" };
		const restore = context({
			stored: {
				models: [
					stored,
					{ ...stored, provider: "other" },
					{ ...stored, api: "openai-completions" },
				],
			},
		});
		expect(await refreshCatalog(restore.ctx, deps())).toEqual([stored]);
		expect(restore.publications).toEqual([]);
	});

	test("fresh catalogs skip network; stale, unclocked and forced refreshes persist", async () => {
		const models = bundledModels();
		const fresh = context({
			allowNetwork: true,
			credential,
			stored: { models, checkedAt: now - CATALOG_TTL_MS + 1 },
		});
		expect(await refreshCatalog(fresh.ctx, deps())).toEqual(models);
		expect(fresh.publications).toEqual([]);
		let fetches = 0;
		for (const overrides of [
			{ stored: { models, checkedAt: now - CATALOG_TTL_MS } },
			{ stored: { models } },
			{ stored: { models, checkedAt: now }, force: true },
		]) {
			const { ctx, publications } = context({ allowNetwork: true, credential, ...overrides });
			const dependencies = deps({
				project: async (access, signal) => {
					expect(access).toBe("test-access");
					expect(signal).toBe(ctx.signal);
					return "test-project";
				},
				fetch: async (url, init) => {
					fetches++;
					expect(String(url)).toBe(CATALOG_URL);
					expect(init?.method).toBe("POST");
					expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-access");
					expect(new Headers(init?.headers).get("User-Agent")).toBe("test-cli");
					expect(JSON.parse(String(init?.body))).toEqual({ project: "test-project" });
					expect(init?.signal).toBeInstanceOf(AbortSignal);
					return Response.json(fixture);
				},
			});
			expect(await refreshCatalog(ctx, dependencies)).toEqual(models);
			expect(publications).toEqual([{ persist: { models, checkedAt: now } }]);
		}
		expect(fetches).toBe(3);
	});

	test("caller cancellation reaches the transport without publishing", async () => {
		const controller = new AbortController();
		controller.abort();
		const { ctx, publications } = context({
			allowNetwork: true,
			credential,
			signal: controller.signal,
		});
		await expect(
			refreshCatalog(
				ctx,
				deps({
					fetch: async (_url, init) => {
						expect(init?.signal?.aborted).toBe(true);
						throw controller.signal.reason;
					},
				}),
			),
		).rejects.toThrow("abort");
		expect(publications).toEqual([]);
	});

	test("failed refreshes are typed, redact credentials and never publish", async () => {
		for (const fetch of [
			async () => new Response("test-access", { status: 503 }),
			async () => new Response("not JSON"),
			async () => Response.json({}),
		]) {
			const { ctx, publications } = context({ allowNetwork: true, credential });
			try {
				await refreshCatalog(ctx, deps({ fetch }));
				throw new Error("expected rejection");
			} catch (error) {
				expect(error).toBeInstanceOf(AntigravityCatalogError);
				expect(String(error)).toContain("antigravity");
				expect(String(error)).toContain("fetchAvailableModels");
				expect(String(error)).not.toContain("test-access");
			}
			expect(publications).toEqual([]);
		}
	});
});
