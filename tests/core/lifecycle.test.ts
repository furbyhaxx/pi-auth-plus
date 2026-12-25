import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Api,
	type Context,
	createAssistantMessageEventStream,
	type Model,
	type ModelsRefreshOptions,
	type ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
	createEventBus,
	type ExtensionAPI,
	type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { channelName, request } from "../../src/core/bus/index.ts";
import type { AppSettings } from "../../src/core/config/catalog.ts";
import { SettingsStore } from "../../src/core/config/index.ts";
import { userSettingsPath } from "../../src/core/paths/index.ts";
import { FAMILIES } from "../../src/families/index.ts";
import piAuthPlus from "../../src/index.ts";
import { CatalogVisibility } from "../../src/models/catalog/runtime.ts";
import * as startupCoordinator from "../../src/models/catalog/startup.ts";
import { GroupRegistrations } from "../../src/models/groups/registration.ts";
import { selectModelIfCurrent } from "../../src/models/runtime/selection.ts";
import { QuotaEngine } from "../../src/quotas/engine.ts";
import * as quotaLine from "../../src/quotas/line/index.ts";
import * as quotaMigration from "../../src/quotas/migrate/index.ts";
import { defaultTokenizerStore } from "../../src/tokens/tokenizer/index.ts";
import * as tokenTracker from "../../src/tokens/tracker/index.ts";
import type { CounterDeps } from "../../src/tokens/types.ts";
import type { AuthCommandDeps } from "../../src/ui/commands/index.ts";
import * as commandsModule from "../../src/ui/commands/index.ts";

function lifecycleFixture(activeModel?: {
	readonly provider: string;
	readonly id: string;
	readonly api?: string;
}) {
	const requests: (ModelsSimpleStreamOptions | undefined)[] = [];
	const runtime = {
		stream(_model: Model<Api>, _context: Context, options?: ModelsSimpleStreamOptions) {
			requests.push(options);
			return createAssistantMessageEventStream();
		},
		streamSimple(_model: Model<Api>, _context: Context, options?: ModelsSimpleStreamOptions) {
			requests.push(options);
			return createAssistantMessageEventStream();
		},
	};
	const model: Model<Api> = {
		id: "model",
		name: "Model",
		provider: "test-provider",
		api: "test-api",
		baseUrl: "https://example.test",
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: 1000,
		maxTokens: 100,
	};
	const handlers = new Map<
		string,
		Array<(payload?: Record<string, unknown>, context?: typeof ctx) => unknown>
	>();
	let activeTools = ["read", "bash"];
	const commands = new Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]>();
	const notices: string[] = [];
	const noticeTones: (string | undefined)[] = [];
	const catalog: Model<Api>[] = [];
	const virtuals = new Map<
		string,
		{ readonly provider: string; readonly id: string; readonly contextWindow?: number }
	>();
	const removed: string[] = [];
	const switches: Model<Api>[] = [];
	const availableVirtuals: string[][] = [];
	let onRefresh: (() => void) | undefined;
	const bus = createEventBus();
	const prompted = Promise.withResolvers<void>();
	const approval = Promise.withResolvers<string | undefined>();
	const authLookups: string[] = [];
	const ctx = {
		cwd: process.env["HOME"],
		model: activeModel ? { ...model, ...activeModel } : undefined,
		modelRegistry: {
			runtime,
			refresh: async (_options?: ModelsRefreshOptions) => {
				onRefresh?.();
				return { errors: new Map(), aborted: false };
			},
			getRegisteredProviderConfig: () => undefined,
			getRegisteredNativeProvider: () => undefined,
			getAll: () => catalog,
			find: (provider: string, id: string) =>
				catalog.find((item) => item.provider === provider && item.id === id),
			getAvailable: () => {
				availableVirtuals.push([...virtuals.keys()]);
				return [
					...catalog,
					...[...virtuals.values()].map((virtual) => ({
						...model,
						...virtual,
						api: "pi-virtual",
					})),
				];
			},
			getProviderAuth: async (provider: string) => {
				authLookups.push(provider);
				return { auth: { apiKey: "test-key" } };
			},
		},
		sessionManager: {
			getSessionId: () => "session",
			getLeafId: () => null,
			getBranch: () => [],
			buildSessionProjection: () => ({ messages: [] }),
		},
		getSystemPrompt: () => "A test prompt for token counting.",
		getContextUsage: () => undefined,
		mode: "rpc",
		hasUI: true,
		isProjectTrusted: () => false,
		ui: {
			notify: (message: string, tone?: string) => {
				notices.push(message);
				noticeTones.push(tone);
			},
			select: async () => {
				prompted.resolve();
				return approval.promise;
			},
		},
	};
	const unexpected = (): never => {
		throw new Error("Unexpected Pi API call");
	};
	const select = (next: Model<Api>): boolean => {
		switches.push(next);
		ctx.model = next;
		return true;
	};
	const pi: ExtensionAPI & {
		setModelIfCurrent(model: Model<Api>, signal: AbortSignal): Promise<boolean>;
	} = {
		on: (event: string, handler: unknown) => {
			if (typeof handler !== "function") return unexpected();
			const list = handlers.get(event) ?? [];
			list.push((payload, context) => handler(payload, context ?? ctx));
			handlers.set(event, list);
			return () => {};
		},
		registerFlag: () => {},
		getFlag: () => false,
		registerCommand: (name, options) => {
			commands.set(name, options);
		},
		registerEntryRenderer: () => {},
		registerProvider: () => {},
		getSettings: () => ({}),
		getCommands: () => [],
		events: bus,
		registerTool: (tool) => {
			if (tool.defaultActive !== false && !activeTools.includes(tool.name))
				activeTools.push(tool.name);
		},
		registerShortcut: unexpected,
		registerMessageRenderer: unexpected,
		registerMarkdownTransformer: unexpected,
		registerToolRenderer: unexpected,
		sendMessage: unexpected,
		sendUserMessage: unexpected,
		appendEntry: unexpected,
		setSessionName: unexpected,
		getSessionName: unexpected,
		setLabel: unexpected,
		exec: unexpected,
		getActiveTools: () => [...activeTools],
		getAllTools: () => [],
		setActiveTools: (names) => {
			activeTools = [...names];
		},
		setModel: async (next) => select(next),
		setModelIfCurrent: async (next, signal) => !signal.aborted && select(next),
		getThinkingLevel: unexpected,
		setThinkingLevel: unexpected,
		unregisterProvider: unexpected,
		registerMcpServer: unexpected,
		unregisterMcpServer: unexpected,
		getMcpServers: unexpected,
		registerVirtualModel: (definition) => {
			virtuals.set(definition.id, definition);
		},
		unregisterVirtualModel: (provider, id) => {
			virtuals.delete(id);
			removed.push(`${provider}/${id}`);
		},
	};
	let shutdownWaiting: (() => void) | undefined;
	const run = async (
		event: string,
		context = ctx,
		payload: Record<string, unknown> = { type: event, reason: "switch" },
	) => {
		for (const handler of handlers.get(event) ?? []) {
			const result = handler(payload, context);
			if (event === "session_shutdown" && result instanceof Promise) shutdownWaiting?.();
			await result;
		}
	};
	/**
	 * Emits like a host that hands every handler its own event and context objects (pig snapshots
	 * them per handler), so no identity-keyed bookkeeping can match an emission.
	 */
	const runSnapshot = async (
		event: string,
		context = ctx,
		payload: Record<string, unknown> = { type: event, reason: "startup" },
	) => {
		for (const handler of handlers.get(event) ?? []) {
			await handler({ ...payload }, { ...context });
		}
	};
	return {
		requests,
		runtime,
		model,
		commands,
		notices,
		noticeTones,
		catalog,
		virtuals,
		removed,
		switches,
		availableVirtuals,
		setRefresh: (handler: (() => void) | undefined) => {
			onRefresh = handler;
		},
		bus,
		prompted,
		approval,
		ctx,
		pi,
		run,
		runSnapshot,
		authLookups,
		setShutdownWaiting: (notify: () => void) => {
			shutdownWaiting = notify;
		},
	};
}

function settingsFixture(settings: Record<string, unknown>): () => void {
	const previous = process.env["PI_CODING_AGENT_DIR"];
	const dir = mkdtempSync(join(tmpdir(), "physical-effects-"));
	writeFileSync(join(dir, "auth-plus.json"), JSON.stringify(settings));
	process.env["PI_CODING_AGENT_DIR"] = dir;
	return () => {
		if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
		else process.env["PI_CODING_AGENT_DIR"] = previous;
		rmSync(dir, { recursive: true, force: true });
	};
}

function groupSettings(
	rules: readonly string[],
	hiddenDefault = "warn",
	rulesScope?: "user" | "trusted-project",
) {
	return settingsFixture({
		models: {
			groups: ["alpha", "beta"].map((id) => ({
				id,
				members: [{ provider: "test-provider", id: "model" }],
			})),
			rules,
			hiddenDefault,
			...(rulesScope ? { rulesScope } : {}),
		},
	});
}

async function saveRules(fixture: ReturnType<typeof lifecycleFixture>, rules: readonly string[]) {
	const refreshed = Promise.withResolvers<void>();
	fixture.setRefresh(refreshed.resolve);
	let opened = false;
	Object.assign(fixture.ctx.ui, {
		custom: async () => {
			if (opened) return undefined;
			opened = true;
			return { editSetting: "models.rules" };
		},
		editor: async () => JSON.stringify(rules),
		select: async () => "This session only",
	});
	const command = fixture.commands.get("auth")?.handler;
	if (!command) throw new Error("Missing auth command");
	await command("settings", { ...fixture.ctx, mode: "tui" } as unknown as ExtensionCommandContext);
	await refreshed.promise;
	await new Promise<void>((resolve) => setImmediate(resolve));
	fixture.setRefresh(undefined);
}

test("factory applies ordered visibility rules before group registration", async () => {
	const cleanup = groupSettings(["group/*", "!group/beta"]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		expect([...fixture.virtuals.keys()]).toEqual(["beta"]);
		await fixture.run("session_start");
		expect([...fixture.virtuals.keys()]).toEqual(["beta"]);
		expect(fixture.virtuals.get("beta")?.contextWindow).toBe(fixture.model.contextWindow);
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
		cleanup();
	}
});

test("startup respects user-only rules for a selected group in a trusted project", async () => {
	const cleanup = groupSettings(["group/alpha"], "warn", "user");
	const project = mkdtempSync(join(tmpdir(), "group-project-"));
	mkdirSync(join(project, ".pi"));
	writeFileSync(
		join(project, ".pi", "auth-plus.json"),
		JSON.stringify({ models: { rules: ["group/beta"] } }),
	);
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	fixture.ctx.cwd = project;
	fixture.ctx.isProjectTrusted = () => true;
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		expect([...fixture.virtuals.keys()]).toEqual(["beta"]);
		await fixture.run("session_start");
		expect([...fixture.virtuals.keys()]).toEqual(["beta"]);
		expect(fixture.notices).toContain(
			"group/alpha is hidden by model rules; the current selection was kept.",
		);
		expect(fixture.switches).toEqual([]);
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
		cleanup();
		rmSync(project, { recursive: true, force: true });
	}
});

for (const policy of ["warn", "fallback", "fallback-physical", "fallback-no-candidate"] as const) {
	test(`rule changes refresh selected groups under ${policy} policy`, async () => {
		const noCandidate = policy === "fallback-no-candidate";
		const noOtherGroup = noCandidate || policy === "fallback-physical";
		const cleanup = groupSettings(
			noOtherGroup ? ["group/beta"] : [],
			policy === "warn" ? "warn" : "fallback",
		);
		const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
		if (!noCandidate) fixture.catalog.push(fixture.model);
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			expect([...fixture.virtuals.keys()]).toEqual(noOtherGroup ? ["alpha"] : ["alpha", "beta"]);
			fixture.notices.length = 0;
			fixture.noticeTones.length = 0;
			await saveRules(fixture, noOtherGroup ? ["group/*"] : ["group/*", "!group/beta"]);
			expect([...fixture.virtuals.keys()]).toEqual(noOtherGroup ? [] : ["beta"]);
			expect(fixture.removed).toEqual(["group/alpha"]);
			if (policy === "fallback" || policy === "fallback-physical") {
				const target = policy === "fallback" ? "group/beta" : "test-provider/model";
				expect(fixture.availableVirtuals.at(-1)).toEqual(noOtherGroup ? [] : ["beta"]);
				expect(fixture.switches.map(({ provider, id }) => `${provider}/${id}`)).toEqual([target]);
				expect(fixture.notices).toEqual([
					`group/alpha is hidden by model rules; switched to ${target}.`,
					"Saved to runtime scope",
				]);
				expect(fixture.noticeTones).toEqual(["info", "info"]);
			} else {
				expect(fixture.switches).toEqual([]);
				expect(fixture.notices).toEqual([
					"group/alpha is hidden by model rules; the current selection was kept.",
					"Saved to runtime scope",
				]);
				expect(fixture.noticeTones).toEqual(["warning", "info"]);
				if (noCandidate) expect(fixture.availableVirtuals.at(-1)).toEqual([]);
			}
			await saveRules(fixture, ["group/*", "!group/alpha", "!group/beta"]);
			expect([...fixture.virtuals.keys()].sort()).toEqual(["alpha", "beta"]);
			expect(fixture.notices).toHaveLength(3);
			expect(fixture.notices.at(-1)).toBe("Saved to runtime scope");
			expect(fixture.virtuals.get("alpha")?.contextWindow).toBe(
				noCandidate ? undefined : fixture.model.contextWindow,
			);
		} finally {
			await fixture.run("session_shutdown");
			start.mockRestore();
			cleanup();
		}
	});
}

test("guarded selection short-circuits cancellation and detects a missing host method", async () => {
	const { pi, model } = lifecycleFixture();
	const legacy = spyOn(pi, "setModel");
	const guarded = spyOn(pi, "setModelIfCurrent");
	const controller = new AbortController();
	controller.abort();
	try {
		expect(await selectModelIfCurrent(pi, model, controller.signal)).toBe("not-applied");
		expect(guarded).not.toHaveBeenCalled();
		guarded.mockRestore();
		Reflect.deleteProperty(pi, "setModelIfCurrent");
		expect(await selectModelIfCurrent(pi, model, controller.signal)).toBe("not-applied");
		expect(await selectModelIfCurrent(pi, model, new AbortController().signal)).toBe("unsupported");
		Reflect.set(pi, "setModelIfCurrent", undefined);
		expect(await selectModelIfCurrent(pi, model, new AbortController().signal)).toBe("unsupported");
		expect(legacy).not.toHaveBeenCalled();
	} finally {
		guarded.mockRestore();
		legacy.mockRestore();
	}
});

test("legacy host keeps a hidden selection, continues startup, and persists rules", async () => {
	const cleanup = groupSettings(["group/alpha"], "fallback");
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	fixture.catalog.push(fixture.model);
	Reflect.deleteProperty(fixture.pi, "setModelIfCurrent");
	const legacy = spyOn(fixture.pi, "setModel");
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings) throw new Error("Missing settings saver");
		expect(start).toHaveBeenCalled();
		expect(legacy).not.toHaveBeenCalled();
		expect(fixture.ctx.model?.id).toBe("alpha");
		expect(fixture.notices).toContain(
			"group/alpha is hidden by model rules; automatic selection is unavailable on this host, so the current selection was kept. Use /model to select a visible model.",
		);
		expect(fixture.noticeTones[fixture.notices.length - 1]).toBe("warning");
		fixture.notices.length = 0;
		const rules = ["group/*", "!group/beta"];
		const outcome = await deps.saveSettings("user", { "models.rules": rules });
		expect(outcome).toMatchObject({ committed: true, scope: "user" });
		expect(JSON.parse(readFileSync(userSettingsPath(), "utf8"))).toMatchObject({
			models: { rules, hiddenDefault: "fallback" },
		});
		expect(legacy).not.toHaveBeenCalled();
		expect(fixture.ctx.model?.id).toBe("alpha");
		expect(fixture.notices).toContain(
			"group/alpha is hidden by model rules; automatic selection is unavailable on this host, so the current selection was kept. Use /model to select a visible model.",
		);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		start.mockRestore();
		legacy.mockRestore();
		cleanup();
	}
});

test("legacy host persists an override and asks for manual reselection", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture({ provider: "test-provider", id: "model" });
	fixture.catalog.push(fixture.model);
	Reflect.deleteProperty(fixture.pi, "setModelIfCurrent");
	const legacy = spyOn(fixture.pi, "setModel");
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.models?.details) throw new Error("Missing model details");
		fixture.notices.length = 0;
		await deps.models.details.save("test-provider", "model", [
			{ field: ["contextWindow"], edit: { kind: "set", value: 2000 } },
		]);
		expect(await deps.models.details.read("test-provider", "model")).toEqual({
			contextWindow: 2000,
		});
		expect(legacy).not.toHaveBeenCalled();
		expect(fixture.ctx.model?.contextWindow).toBe(1000);
		expect(fixture.notices).toEqual([
			"Model override saved; automatic reselection is unavailable on this host. Use /model to reselect the model and apply it.",
		]);
		expect(fixture.noticeTones.at(-1)).toBe("warning");
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		start.mockRestore();
		legacy.mockRestore();
		cleanup();
	}
});

async function respond(fixture: ReturnType<typeof lifecycleFixture>, provider: string) {
	const model = { ...fixture.model, provider };
	fixture.runtime.stream(model, { messages: [] });
	const response = fixture.requests.at(-1)?.onResponse;
	if (!response) throw new Error("Missing physical response hook");
	await response({ status: 200, headers: {} }, model);
	return response;
}

test("shutdown clears the idle header-ingest deadline before replacement", async () => {
	const fixture = lifecycleFixture();
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		const timeouts = spyOn(globalThis, "setTimeout");
		const clears = spyOn(globalThis, "clearTimeout");
		try {
			await fixture.run("session_shutdown");
			await fixture.run("session_start");
			const index = timeouts.mock.calls.findIndex((args) => args[1] === 2_000);
			const deadline = timeouts.mock.results[index]?.value;
			if (deadline === undefined) throw new Error("Missing shutdown deadline");
			expect(clears.mock.calls.some(([cleared]) => cleared === deadline)).toBe(true);
		} finally {
			for (const [index, args] of timeouts.mock.calls.entries()) {
				const timer = timeouts.mock.results[index]?.value;
				if (
					args[1] === 2_000 &&
					timer !== undefined &&
					!clears.mock.calls.some(([cleared]) => cleared === timer)
				)
					clearTimeout(Number(timer));
			}
			timeouts.mockRestore();
			clears.mockRestore();
		}
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
	}
});

test("shutdown clears its deadline after pending headers settle during replacement", async () => {
	const fixture = lifecycleFixture();
	const replacement = { ...fixture.ctx };
	const pending = Promise.withResolvers<string | undefined>();
	const waiting = Promise.withResolvers<void>();
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const stop = spyOn(QuotaEngine.prototype, "stop");
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	ingest.mockImplementationOnce(() => pending.promise);
	let shutdown: Promise<void> | undefined;
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		await respond(fixture, "test-provider");
		fixture.setShutdownWaiting(waiting.resolve);
		const timeouts = spyOn(globalThis, "setTimeout");
		const clears = spyOn(globalThis, "clearTimeout");
		try {
			shutdown = fixture.run("session_shutdown");
			await waiting.promise;
			const index = timeouts.mock.calls.findIndex((args) => args[1] === 2_000);
			const deadline = timeouts.mock.results[index]?.value;
			if (deadline === undefined) throw new Error("Missing shutdown deadline");
			expect(clears.mock.calls.some(([cleared]) => cleared === deadline)).toBe(false);
			await fixture.run("session_start", replacement);
			const replacementStops = stop.mock.calls.length;
			pending.resolve(undefined);
			await shutdown;
			expect(clears.mock.calls.some(([cleared]) => cleared === deadline)).toBe(true);
			expect(stop).toHaveBeenCalledTimes(replacementStops);
			await respond(fixture, "test-provider");
			expect(ingest).toHaveBeenCalledTimes(2);
		} finally {
			pending.resolve(undefined);
			await shutdown;
			for (const [index, args] of timeouts.mock.calls.entries()) {
				const timer = timeouts.mock.results[index]?.value;
				if (
					args[1] === 2_000 &&
					timer !== undefined &&
					!clears.mock.calls.some(([cleared]) => cleared === timer)
				)
					clearTimeout(Number(timer));
			}
			timeouts.mockRestore();
			clears.mockRestore();
		}
	} finally {
		await fixture.run("session_shutdown", replacement);
		start.mockRestore();
		stop.mockRestore();
		ingest.mockRestore();
	}
});

test("shutdown bounds the header-ingest drain with an unreferenced deadline", async () => {
	const fixture = lifecycleFixture();
	const pending = Promise.withResolvers<string | undefined>();
	const waiting = Promise.withResolvers<void>();
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockReturnValue(pending.promise);
	let shutdown: Promise<void> | undefined;
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		await respond(fixture, "test-provider");
		fixture.setShutdownWaiting(waiting.resolve);
		const timeouts = spyOn(globalThis, "setTimeout");
		const clears = spyOn(globalThis, "clearTimeout");
		const guard = Promise.withResolvers<void>();
		const watchdog = setTimeout(
			() => guard.reject(new Error("Shutdown exceeded its bound")),
			3_000,
		);
		try {
			const started = performance.now();
			shutdown = fixture.run("session_shutdown");
			await waiting.promise;
			const index = timeouts.mock.calls.findIndex((args) => args[1] === 2_000);
			const deadline = timeouts.mock.results[index]?.value;
			if (
				typeof deadline !== "object" ||
				deadline === null ||
				!("hasRef" in deadline) ||
				typeof deadline.hasRef !== "function"
			)
				throw new Error("Missing shutdown deadline");
			expect(deadline.hasRef()).toBe(false);
			await Promise.race([shutdown, guard.promise]);
			expect(performance.now() - started).toBeGreaterThanOrEqual(1_900);
			expect(clears.mock.calls.some(([cleared]) => cleared === deadline)).toBe(true);
		} finally {
			pending.resolve(undefined);
			await shutdown;
			clearTimeout(watchdog);
			for (const [index, args] of timeouts.mock.calls.entries()) {
				const timer = timeouts.mock.results[index]?.value;
				if (
					args[1] === 2_000 &&
					timer !== undefined &&
					!clears.mock.calls.some(([cleared]) => cleared === timer)
				)
					clearTimeout(Number(timer));
			}
			timeouts.mockRestore();
			clears.mockRestore();
		}
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
		ingest.mockRestore();
	}
}, 5_000);

test("session replacement fences physical responses, resets and shutdown work", async () => {
	const {
		requests,
		runtime,
		model,
		commands,
		notices,
		bus,
		prompted,
		approval,
		ctx,
		pi,
		run,
		setShutdownWaiting,
	} = lifecycleFixture();
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	const list = spyOn(QuotaEngine.prototype, "listResets").mockResolvedValue({
		provider: "codex",
		fetchedAt: 0,
		available: 1,
		credits: [{ id: "credit", type: "reset", status: "available" }],
	});
	const consume = spyOn(QuotaEngine.prototype, "consumeReset").mockResolvedValue({
		provider: "codex",
		creditId: "credit",
		windowsReset: 1,
		code: "reset",
	});
	const family = FAMILIES.find((entry) => entry.id === "opencode");
	const originalRegister = family?.register;
	if (!family || !originalRegister) throw new Error("Missing OpenCode family registration");
	const shutdowns: { event: object; ctx: unknown }[] = [];
	const register = spyOn(family, "register").mockImplementation((familyPi, host) => {
		familyPi.on("session_shutdown", (event, context) => {
			shutdowns.push({ event, ctx: context });
		});
		return originalRegister(familyPi, host);
	});
	try {
		await piAuthPlus(pi);
		const auth = commands.get("auth")?.handler;
		if (!auth) throw new Error("Missing auth command");
		const invoke = () => auth("", ctx as unknown as ExtensionCommandContext);
		await invoke();
		expect(notices).toEqual([]);
		await run("session_start");
		notices.length = 0;
		await invoke();
		expect(notices).toHaveLength(1);
		runtime.stream(model, { messages: [] });
		await run("session_shutdown");
		await invoke();
		expect(notices).toHaveLength(1);
		await run("session_start");
		notices.length = 0;
		await invoke();
		expect(notices).toHaveLength(1);
		runtime.streamSimple(model, { messages: [] });
		const old = requests[0]?.onResponse;
		const current = requests[1]?.onResponse;
		if (!old || !current) throw new Error("Missing physical response hooks");
		await old({ status: 200, headers: { owner: "old" } }, model);
		await current({ status: 200, headers: { owner: "current" } }, model);
		expect(ingest.mock.calls).toEqual([[{ owner: "current" }, "test-provider", { strict: true }]]);
		await run("session_start");
		runtime.stream(model, { messages: [] });
		const replacement = requests[2]?.onResponse;
		if (!replacement) throw new Error("Missing replacement response hook");
		await current({ status: 200, headers: { owner: "previous" } }, model);
		await replacement({ status: 200, headers: { owner: "replacement" } }, model);
		expect(ingest.mock.calls).toEqual([
			[{ owner: "current" }, "test-provider", { strict: true }],
			[{ owner: "replacement" }, "test-provider", { strict: true }],
		]);
		bus.emit(channelName("quotas", "reset"), {
			nonce: "reset-request",
			payload: { provider: "codex", confirm: true },
		});
		await prompted.promise;
		const restarting = run("session_start");
		approval.resolve("Spend 1 credit now (cannot be undone)");
		await restarting;
		expect(consume).not.toHaveBeenCalled();

		const pending = Promise.withResolvers<string | undefined>();
		ingest.mockImplementationOnce(() => pending.promise);
		runtime.stream(model, { messages: [] });
		const beforeShutdown = requests[3]?.onResponse;
		if (!beforeShutdown) throw new Error("Missing pre-shutdown response hook");
		await beforeShutdown({ status: 200, headers: { owner: "pending" } }, model);
		const waiting = Promise.withResolvers<void>();
		setShutdownWaiting(waiting.resolve);
		const shutdownEvent = { type: "session_shutdown", reason: "switch" };
		const previousShutdowns = shutdowns.length;
		const shutdown = run("session_shutdown", ctx, shutdownEvent);
		await waiting.promise;
		await run("session_start");
		pending.resolve(undefined);
		await shutdown;
		expect(shutdowns).toHaveLength(previousShutdowns + 1);
		expect(shutdowns.at(-1)?.event).toBe(shutdownEvent);
		expect(shutdowns.at(-1)?.ctx).toBe(ctx);
		runtime.stream(model, { messages: [] });
		const afterShutdown = requests[4]?.onResponse;
		if (!afterShutdown) throw new Error("Missing post-shutdown response hook");
		await afterShutdown({ status: 200, headers: { owner: "new-session" } }, model);
		expect(ingest.mock.calls.at(-1)).toEqual([
			{ owner: "new-session" },
			"test-provider",
			{ strict: true },
		]);
	} finally {
		await run("session_shutdown");
		start.mockRestore();
		ingest.mockRestore();
		list.mockRestore();
		consume.mockRestore();
		register.mockRestore();
	}
});

test("session settings saves run the shared effects for each setting path", async () => {
	const agentDir = mkdtempSync(join(tmpdir(), "auth-plus-effects-"));
	const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
	process.env["PI_CODING_AGENT_DIR"] = agentDir;
	const { pi, run, ctx, model, notices } = lifecycleFixture();
	const events: string[] = [];
	const visibilityProviders: string[][] = [];
	const visibilityEntered = Promise.withResolvers<void>();
	const visibilityRelease = Promise.withResolvers<void>();
	let waitForVisibility = false;
	const family = FAMILIES[0];
	if (!family) throw new Error("Missing family");
	const previousHook = Object.getOwnPropertyDescriptor(family, "settingsChanged");
	Object.defineProperty(family, "settingsChanged", {
		configurable: true,
		value: (keys: readonly string[], signal: AbortSignal) => {
			expect(signal.aborted).toBe(false);
			events.push(`family:${keys.join(",")}`);
		},
	});
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	const createLine = quotaLine.createQuotaLine;
	const line = spyOn(quotaLine, "createQuotaLine").mockImplementation((...args) => {
		const created = createLine(...args);
		return { ...created, settingsChanged: () => events.push("line") };
	});
	const createTracker = tokenTracker.createTokenTracker;
	const tracker = spyOn(tokenTracker, "createTokenTracker").mockImplementation((...args) => {
		const created = createTracker(...args);
		return {
			...created,
			refresh: async () => {
				events.push("tokens");
				return undefined;
			},
		};
	});
	const visibility = spyOn(CatalogVisibility.prototype, "apply").mockImplementation(
		async (_context, providers = [], owner) => {
			events.push("visibility");
			visibilityProviders.push([...providers]);
			if (waitForVisibility) {
				visibilityEntered.resolve();
				await visibilityRelease.promise;
			}
			return { signal: owner ?? new AbortController().signal, warnings: [] };
		},
	);
	const applyGroups = GroupRegistrations.prototype.apply;
	const groups = spyOn(GroupRegistrations.prototype, "apply").mockImplementation(function (
		this: GroupRegistrations,
		catalog,
	) {
		events.push("groups");
		return applyGroups.call(this, catalog);
	});
	const virtualModels = spyOn(pi, "registerVirtualModel");
	const group = {
		id: "team",
		strategy: "sticky" as const,
		triggers: ["auth" as const],
		members: [{ provider: model.provider, id: model.id, tier: 1 }],
	};
	ctx.modelRegistry.getAll = () => [model];
	try {
		await piAuthPlus(pi);
		await run("session_start");
		if (!deps?.saveSettings || !deps.settings || !deps.models || !deps.groups)
			throw new Error("Settings integration was not installed");
		const save = deps.saveSettings;
		for (const [changes, key, expected] of [
			[{ "models.groups": [group] }, "models.groups", ["line", "visibility", "groups", "tokens"]],
			[
				{ "models.rules": ["provider/model"] },
				"models.rules",
				["line", "visibility", "groups", "tokens"],
			],
			[
				{ "models.rulesScope": "user" },
				"models.rulesScope",
				["line", "visibility", "groups", "tokens"],
			],
			[
				{ "models.hiddenDefault": "fallback" },
				"models.hiddenDefault",
				["line", "visibility", "groups", "tokens"],
			],
			[{ "models.aliases": [] }, "models.aliases", ["line", "visibility", "groups", "tokens"]],
			[{ "claude.replacePatterns": [] }, "claude.replacePatterns", ["line", "tokens"]],
			[{ "quotas.linePlacement": "off" }, "quotas.linePlacement", ["line"]],
			[{ "openai.verbosity": "low" }, "openai.verbosity", ["line"]],
		] as const) {
			events.length = 0;
			const outcome = await save("runtime", changes);
			expect(outcome).toEqual({ committed: true, scope: "runtime", shadowed: [], warnings: [] });
			expect(events).toEqual([...expected, `family:${key}`]);
			if (key === "models.aliases") expect(visibilityProviders.at(-1)?.length).toBeGreaterThan(0);
		}
		expect(virtualModels).toHaveBeenCalled();
		expect(groups.mock.calls.at(-1)?.[0]).toEqual([model]);

		events.length = 0;
		const store = deps.settings.store();
		const persistence = spyOn(store, "save");
		waitForVisibility = true;
		const applied = save("runtime", { "models.groups": [group] });
		await visibilityEntered.promise;
		expect(events).toEqual(["line", "visibility"]);
		waitForVisibility = false;
		visibilityRelease.resolve();
		await applied;
		expect(persistence).toHaveBeenCalledTimes(1);
		expect(events).toEqual(["line", "visibility", "groups", "tokens", "family:models.groups"]);
		persistence.mockRestore();

		for (const saveLegacy of [
			() => deps?.groups?.save([group], "runtime"),
			() => deps?.models?.save([], "runtime"),
			() => deps?.models?.details?.aliases?.save([], "runtime"),
		]) {
			events.length = 0;
			await saveLegacy();
			expect(events.slice(0, 4)).toEqual(["line", "visibility", "groups", "tokens"]);
			expect(events.filter((event) => event.startsWith("family:"))).toHaveLength(1);
		}
		const quotas = deps.quotas?.();
		if (!quotas || typeof quotas === "string") throw new Error("Missing quota panel");
		events.length = 0;
		const outcome = await quotas.setLinePlacement("off", "user");
		expect(outcome).toEqual({
			committed: true,
			scope: "user",
			shadowed: ["quotas.linePlacement"],
			warnings: [],
		});
		expect(events).toEqual(["line", "family:quotas.linePlacement"]);
		expect(notices).toEqual([]);
		expect(await deps.groups.save([group], "project")).toMatchObject({
			committed: false,
			error: expect.any(String),
		});
	} finally {
		visibilityRelease.resolve();
		await run("session_shutdown");
		capture.mockRestore();
		line.mockRestore();
		tracker.mockRestore();
		visibility.mockRestore();
		groups.mockRestore();
		virtualModels.mockRestore();
		if (previousHook) Object.defineProperty(family, "settingsChanged", previousHook);
		else Reflect.deleteProperty(family, "settingsChanged");
		if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
		else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
		rmSync(agentDir, { recursive: true });
	}
});

test("committed settings report each failed effect and continue to later effects", async () => {
	const { pi, run, notices } = lifecycleFixture();
	const first = FAMILIES[0];
	const second = FAMILIES[1];
	if (!first || !second) throw new Error("Missing families");
	const previousFirst = Object.getOwnPropertyDescriptor(first, "settingsChanged");
	const previousSecond = Object.getOwnPropertyDescriptor(second, "settingsChanged");
	const events: string[] = [];
	Object.defineProperty(first, "settingsChanged", {
		configurable: true,
		value: () => {
			events.push("first family");
			throw new Error("family unavailable");
		},
	});
	Object.defineProperty(second, "settingsChanged", {
		configurable: true,
		value: () => events.push("second family"),
	});
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	const createLine = quotaLine.createQuotaLine;
	const line = spyOn(quotaLine, "createQuotaLine").mockImplementation((...args) => ({
		...createLine(...args),
		settingsChanged: () => {
			events.push("line");
			throw new Error("line unavailable");
		},
	}));
	const createTracker = tokenTracker.createTokenTracker;
	const tracker = spyOn(tokenTracker, "createTokenTracker").mockImplementation((...args) => ({
		...createTracker(...args),
		refresh: async () => {
			events.push("tokens");
			throw new Error("tokens unavailable");
		},
	}));
	let failCatalog = false;
	let failGroups = false;
	const visibility = spyOn(CatalogVisibility.prototype, "apply").mockImplementation(
		async (_ctx, _providers, owner) => {
			if (failCatalog) {
				events.push("visibility");
				throw new Error("catalog unavailable");
			}
			return { signal: owner ?? new AbortController().signal, warnings: [] };
		},
	);
	const applyGroups = GroupRegistrations.prototype.apply;
	const groups = spyOn(GroupRegistrations.prototype, "apply").mockImplementation(function (
		this: GroupRegistrations,
		catalog,
	) {
		if (failCatalog || failGroups) events.push("groups");
		if (failGroups) throw new Error("groups unavailable");
		return applyGroups.call(this, catalog);
	});
	try {
		await piAuthPlus(pi);
		await run("session_start");
		if (!deps?.saveSettings || !deps.settings || !deps.models)
			throw new Error("Missing settings integration");
		failCatalog = true;
		failGroups = true;
		const outcome = await deps.saveSettings("runtime", { "models.rules": [] });
		expect(outcome.committed).toBe(true);
		if (!outcome.committed) throw new Error("Settings were not committed");
		expect(outcome.warnings).toEqual([
			expect.stringContaining("line unavailable"),
			expect.stringContaining("catalog unavailable"),
			expect.stringContaining("groups unavailable"),
			expect.stringContaining("tokens unavailable"),
			expect.stringContaining("family unavailable"),
		]);
		expect(events).toEqual([
			"line",
			"visibility",
			"groups",
			"tokens",
			"first family",
			"second family",
		]);
		events.length = 0;
		const modelOutcome = await deps.models.save([], "runtime");
		expect(modelOutcome).toEqual(outcome);
		expect(notices).toEqual([]);
		events.length = 0;
		const repeated = await deps.saveSettings("runtime", { "models.rules": [] });
		expect(repeated).toEqual(outcome);
		expect(notices).toEqual([]);
		expect(events).toEqual([
			"line",
			"visibility",
			"groups",
			"tokens",
			"first family",
			"second family",
		]);
		failCatalog = false;
		events.length = 0;
		const groupFailure = await deps.saveSettings("runtime", { "models.rules": [] });
		if (!groupFailure.committed) throw new Error("Settings were not committed");
		expect(groupFailure.warnings).toEqual([
			expect.stringContaining("line unavailable"),
			expect.stringContaining("Model group refresh failed: groups unavailable"),
			expect.stringContaining("tokens unavailable"),
			expect.stringContaining("family unavailable"),
		]);
		expect(events).toEqual(["line", "groups", "tokens", "first family", "second family"]);
		failCatalog = true;
		failGroups = false;
		events.length = 0;
		const catalogFailure = await deps.saveSettings("runtime", { "models.rules": [] });
		if (!catalogFailure.committed) throw new Error("Settings were not committed");
		expect(catalogFailure.warnings).toEqual([
			expect.stringContaining("line unavailable"),
			expect.stringContaining("Model catalog refresh failed: catalog unavailable"),
			expect.stringContaining("tokens unavailable"),
			expect.stringContaining("family unavailable"),
		]);
		expect(events).toEqual([
			"line",
			"visibility",
			"groups",
			"tokens",
			"first family",
			"second family",
		]);
	} finally {
		await run("session_shutdown");
		capture.mockRestore();
		line.mockRestore();
		tracker.mockRestore();
		visibility.mockRestore();
		groups.mockRestore();
		if (previousFirst) Object.defineProperty(first, "settingsChanged", previousFirst);
		else Reflect.deleteProperty(first, "settingsChanged");
		if (previousSecond) Object.defineProperty(second, "settingsChanged", previousSecond);
		else Reflect.deleteProperty(second, "settingsChanged");
	}
});

test("old settings effects stop before touching a replacement session", async () => {
	const { pi, run, ctx, model } = lifecycleFixture();
	const replacement = { ...ctx, modelRegistry: { ...ctx.modelRegistry, getAll: () => [model] } };
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const events: string[] = [];
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	let delay = false;
	const visibility = spyOn(CatalogVisibility.prototype, "apply").mockImplementation(
		async (_ctx, _providers, owner) => {
			if (delay) {
				entered.resolve();
				await release.promise;
			}
			return { signal: owner ?? new AbortController().signal, warnings: [] };
		},
	);
	const applyGroups = GroupRegistrations.prototype.apply;
	const groups = spyOn(GroupRegistrations.prototype, "apply").mockImplementation(function (
		this: GroupRegistrations,
		catalog,
	) {
		events.push(catalog?.includes(model) ? "replacement groups" : "old groups");
		return applyGroups.call(this, catalog);
	});
	try {
		await piAuthPlus(pi);
		await run("session_start");
		if (!deps?.saveSettings || !deps.settings) throw new Error("Missing settings saver");
		const oldStore = deps.settings.store();
		delay = true;
		const pending = deps.saveSettings("runtime", { "models.groups": [] });
		await entered.promise;
		const queued = deps.saveSettings("runtime", { "synthetic.webSearch": true });
		delay = false;
		await run("session_start", replacement);
		const newStore = deps.settings.store();
		expect(newStore).not.toBe(oldStore);
		events.length = 0;
		release.resolve();
		const result = await pending;
		expect(result).toMatchObject({
			committed: true,
			warnings: [expect.stringMatching(/session/i)],
		});
		expect(await queued).toMatchObject({
			committed: false,
			error: expect.stringMatching(/session/i),
		});
		expect(oldStore.get("synthetic.webSearch")).toBe(false);
		expect(newStore.get("synthetic.webSearch")).toBe(false);
		expect(events).toEqual([]);
	} finally {
		release.resolve();
		await run("session_shutdown", replacement);
		capture.mockRestore();
		visibility.mockRestore();
		groups.mockRestore();
	}
});

test("committed saves report catalog and group failures and retry failed providers", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const attempts: string[] = [];
	let failGroup = false;
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	const register = fixture.pi.registerVirtualModel;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		attempts.push(definition.id);
		if (failGroup && definition.id === "alpha") throw new Error("group collision");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings || !deps.settings) throw new Error("Missing settings integration");
		const calls: string[][] = [];
		fixture.ctx.modelRegistry.refresh = async (options) => {
			calls.push([...(options?.providers ?? [])]);
			return {
				errors:
					calls.length === 1
						? new Map([["synthetic", new Error("catalog unavailable")]])
						: new Map(),
				aborted: false,
			};
		};
		failGroup = true;
		attempts.length = 0;
		fixture.notices.length = 0;
		const changes = { "models.rules": ["!synthetic/*"] };
		const first = await deps.saveSettings("runtime", changes);
		if (!first.committed) throw new Error("Settings were not committed");
		expect(deps.settings.store().get("models.rules")).toEqual(changes["models.rules"]);
		expect(first.warnings).toEqual([
			expect.stringContaining("Model refresh for synthetic failed: catalog unavailable"),
			expect.stringContaining("Could not register group/alpha: group collision"),
		]);
		expect(attempts).toEqual(["alpha", "beta"]);
		expect(fixture.notices).toEqual([]);
		failGroup = false;
		const second = await deps.saveSettings("runtime", changes);
		expect(second).toMatchObject({ committed: true, warnings: [] });
		expect(calls[0]).toContain("synthetic");
		expect(calls[1]).toEqual(["synthetic"]);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("startup reports a group failure introduced after physical hooks are installed", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const attempts: string[] = [];
	const register = fixture.pi.registerVirtualModel;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		attempts.push(definition.id);
		if (definition.id === "alpha" && attempts.length === 5) throw new Error("group unavailable");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		expect(attempts).toEqual(["alpha", "beta", "alpha", "beta", "alpha", "beta"]);
		expect(fixture.virtuals.get("beta")?.contextWindow).toBe(fixture.model.contextWindow);
		expect(fixture.notices).toEqual([
			"Could not register group/alpha: group unavailable. Check the group configuration and model conflicts, then retry.",
		]);
		expect(fixture.noticeTones).toEqual(["warning"]);
	} finally {
		await fixture.run("session_shutdown");
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("startup group warnings deduplicate across stages and reset for each session", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const attempts: string[] = [];
	const register = fixture.pi.registerVirtualModel;
	let inSession = false;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		if (inSession) attempts.push(definition.id);
		if (inSession && definition.id === "alpha") throw new Error("group unavailable");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		inSession = true;
		const warning =
			"Could not register group/alpha: group unavailable. Check the group configuration and model conflicts, then retry.";
		for (let session = 0; session < 2; session++) {
			attempts.length = 0;
			fixture.notices.length = 0;
			fixture.noticeTones.length = 0;
			await fixture.run("session_start");
			expect(attempts).toEqual(["alpha", "beta", "alpha", "beta"]);
			expect(fixture.virtuals.get("beta")?.contextWindow).toBe(fixture.model.contextWindow);
			expect(fixture.notices).toEqual([warning]);
			expect(fixture.noticeTones).toEqual(["warning"]);
		}
	} finally {
		await fixture.run("session_shutdown");
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("startup reports new group warnings without repeating earlier group failures", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	const attempts: string[] = [];
	const register = fixture.pi.registerVirtualModel;
	let inSession = false;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		if (inSession) attempts.push(definition.id);
		if (inSession && definition.id === "alpha") throw new Error("alpha unavailable");
		if (inSession && definition.id === "beta" && attempts.length === 4)
			throw new Error("beta unavailable");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		inSession = true;
		await fixture.run("session_start");
		expect(attempts).toEqual(["alpha", "beta", "alpha", "beta"]);
		expect(fixture.notices).toEqual([
			"Could not register group/alpha: alpha unavailable. Check the group configuration and model conflicts, then retry.",
			"Could not register group/beta: beta unavailable. Check the group configuration and model conflicts, then retry.",
		]);
		expect(fixture.noticeTones).toEqual(["warning", "warning"]);
	} finally {
		await fixture.run("session_shutdown");
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("startup discards group warnings when the session ends during registration", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	const attempts: string[] = [];
	const register = fixture.pi.registerVirtualModel;
	let shutdown: Promise<void> | undefined;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		attempts.push(definition.id);
		if (definition.id === "alpha" && attempts.length === 5) {
			shutdown = fixture.run("session_shutdown");
			throw new Error("late group failure");
		}
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!shutdown) throw new Error("Session did not shut down during registration");
		await shutdown;
		expect(attempts).toEqual(["alpha", "beta", "alpha", "beta", "alpha", "beta"]);
		expect(fixture.notices).toEqual([]);
	} finally {
		if (shutdown) await shutdown;
		else await fixture.run("session_shutdown");
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("overlapping startup keeps token, quota and physical resources with the replacement", async () => {
	const fixture = lifecycleFixture();
	const old = {
		...fixture.ctx,
		cwd: "/old-session",
		model: { ...fixture.model, id: "old-model" },
	};
	const fresh = {
		...fixture.ctx,
		cwd: "/fresh-session",
		model: { ...fixture.model, id: "fresh-model" },
	};
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const ready: string[] = [];
	const lineStarts: string[] = [];
	let lineStops = 0;
	fixture.bus.on(channelName("tokens", "ready"), () => ready.push("tokens"));
	fixture.bus.on(channelName("quotas", "ready"), () => ready.push("quotas"));
	const createLine = quotaLine.createQuotaLine;
	const line = spyOn(quotaLine, "createQuotaLine").mockImplementation((...args) => {
		const created = createLine(...args);
		return {
			...created,
			start: (ctx) => {
				if (!("cwd" in ctx) || typeof ctx.cwd !== "string") throw new Error("Missing cwd");
				lineStarts.push(ctx.cwd);
				created.start(ctx);
			},
			stop: () => {
				lineStops++;
				created.stop();
			},
		};
	});
	const engineStart = spyOn(QuotaEngine.prototype, "start");
	const engineStop = spyOn(QuotaEngine.prototype, "stop");
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	const applyGroups = spyOn(GroupRegistrations.prototype, "apply");
	let restoreLoad = () => {};
	try {
		await piAuthPlus(fixture.pi);
		const originalLoad = SettingsStore.prototype.load;
		let loads = 0;
		const load = spyOn(SettingsStore.prototype, "load").mockImplementation(async function (
			this: AppSettings,
		) {
			if (++loads === 1) {
				entered.resolve();
				await release.promise;
			}
			return originalLoad.call(this);
		});
		restoreLoad = () => load.mockRestore();
		const oldStartup = fixture.run("session_start", old);
		await entered.promise;
		await fixture.run("session_start", fresh);
		const before = {
			lineStops,
			engineStops: engineStop.mock.calls.length,
			groups: applyGroups.mock.calls.length,
		};
		const firstToken = await request(fixture.bus, "tokens", "query", { refresh: true }, (v) => v);
		expect(firstToken).toMatchObject({ ok: true, report: { model: "fresh-model" } });
		fixture.runtime.stream(fixture.model, { messages: [] });
		const response = fixture.requests.at(-1)?.onResponse;
		if (!response) throw new Error("Missing replacement physical response hook");
		release.resolve();
		await oldStartup;
		const token = await request(fixture.bus, "tokens", "query", { refresh: true }, (v) => v);
		const quota = await request(fixture.bus, "quotas", "query", {}, (v) => v);
		await response({ status: 200, headers: { owner: "fresh" } }, fixture.model);
		const physicalModel = { ...fixture.model, provider: "opencode" };
		fixture.runtime.stream(physicalModel, { messages: [] });
		const payload = fixture.requests.at(-1)?.onPayload;
		if (!payload) throw new Error("Missing replacement physical payload hook");
		const transformed = await payload(
			{ model: physicalModel.id, messages: [{ role: "system", content: "system" }] },
			physicalModel,
		);
		expect({
			ready,
			lineStarts,
			lineStops: lineStops - before.lineStops,
			engineStarts: engineStart.mock.calls.length,
			engineStops: engineStop.mock.calls.length - before.engineStops,
			groupApplications: applyGroups.mock.calls.length - before.groups,
			token,
			quota,
			ingest: ingest.mock.calls,
			physical: JSON.stringify(transformed),
		}).toMatchObject({
			ready: ["tokens", "quotas"],
			lineStarts: ["/fresh-session"],
			lineStops: 0,
			engineStarts: 1,
			engineStops: 0,
			groupApplications: 0,
			token: { ok: true, report: { model: "fresh-model" } },
			quota: { ok: true },
			ingest: [[{ owner: "fresh" }, "test-provider", { strict: true }]],
			physical: expect.stringContaining("Working directory: /fresh-session"),
		});
	} finally {
		release.resolve();
		await fixture.run("session_shutdown", fresh);
		restoreLoad();
		applyGroups.mockRestore();
		ingest.mockRestore();
		engineStop.mockRestore();
		engineStart.mockRestore();
		line.mockRestore();
	}
});

test("superseded family startup cannot replace the current session identity or activate again", async () => {
	const fixture = lifecycleFixture();
	const old = { ...fixture.ctx, cwd: "/old-session" };
	const fresh = { ...fixture.ctx, cwd: "/fresh-session" };
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const familyEntered = Promise.withResolvers<void>();
	const familyRelease = Promise.withResolvers<void>();
	const activations: { event: object; ctx: unknown }[] = [];
	const switches: { event: object; ctx: unknown }[] = [];
	let followingStarts = 0;
	const family = FAMILIES.find((entry) => entry.id === "opencode");
	const originalRegister = family?.register;
	if (!family || !originalRegister) throw new Error("Missing OpenCode family registration");
	const register = spyOn(family, "register").mockImplementation((pi, host) => {
		pi.on("session_start", async (event, ctx) => {
			activations.push({ event, ctx });
			familyEntered.resolve();
			await familyRelease.promise;
		});
		pi.on("session_start", () => {
			followingStarts++;
		});
		pi.on("session_before_switch", (event, ctx) => {
			switches.push({ event, ctx });
		});
		return originalRegister(pi, host);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let restoreLoad = () => {};
	let oldStartup: Promise<void> | undefined;
	let freshStartup: Promise<void> | undefined;
	const opencodeSession = async () => {
		fixture.runtime.stream({ ...fixture.model, provider: "opencode" }, { messages: [] });
		const transform = fixture.requests.at(-1)?.transformHeaders;
		if (!transform) throw new Error("Missing OpenCode header transform");
		return (await transform({}))["x-opencode-session"];
	};
	try {
		await piAuthPlus(fixture.pi);
		const originalLoad = SettingsStore.prototype.load;
		const load = spyOn(SettingsStore.prototype, "load").mockImplementationOnce(async function (
			this: AppSettings,
		) {
			entered.resolve();
			await release.promise;
			return originalLoad.call(this);
		});
		restoreLoad = () => load.mockRestore();
		oldStartup = fixture.run("session_start", old);
		await entered.promise;
		const freshEvent = { type: "session_start", reason: "switch" };
		freshStartup = fixture.run("session_start", fresh, freshEvent);
		await familyEntered.promise;
		await Promise.resolve();
		expect(followingStarts).toBe(0);
		familyRelease.resolve();
		await freshStartup;
		expect(followingStarts).toBe(1);
		const freshSession = await opencodeSession();
		expect(freshSession).toMatch(/^ses_/);
		expect(activations).toHaveLength(1);
		expect(activations[0]?.event).toBe(freshEvent);
		expect(activations[0]?.ctx).toBe(fresh);
		release.resolve();
		await oldStartup;
		expect(await opencodeSession()).toBe(freshSession);
		expect(activations).toHaveLength(1);
		expect(followingStarts).toBe(1);
		const switchEvent = { type: "session_before_switch", reason: "switch" };
		await fixture.run("session_before_switch", fresh, switchEvent);
		expect(switches).toHaveLength(1);
		expect(switches[0]?.event).toBe(switchEvent);
		expect(switches[0]?.ctx).toBe(fresh);
	} finally {
		release.resolve();
		familyRelease.resolve();
		await oldStartup;
		await freshStartup;
		await fixture.run("session_shutdown", fresh);
		restoreLoad();
		start.mockRestore();
		register.mockRestore();
	}
});

test("an in-flight carry-over retains its original store after replacement", async () => {
	const fixture = lifecycleFixture();
	const old = { ...fixture.ctx, cwd: "/old-session" };
	const fresh = { ...fixture.ctx, cwd: "/fresh-session" };
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const stores: AppSettings[] = [];
	const directories: string[] = [];
	const migration = spyOn(quotaMigration, "carryOverPiQuotas").mockImplementation(
		async (options) => {
			stores.push(options.settings);
			directories.push(options.cwd);
			if (directories.length === 1) {
				entered.resolve();
				await release.promise;
				await options.settings.save("runtime", { "quotas.linePlacement": "off" });
				return { info: ["old migration"], warnings: ["old migration warning"] };
			}
			return { info: [], warnings: [] };
		},
	);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		const oldStartup = fixture.run("session_start", old);
		await entered.promise;
		await fixture.run("session_start", fresh);
		if (!deps?.settings) throw new Error("Missing settings integration");
		const current = deps.settings.store();
		const placement = current.get("quotas.linePlacement");
		release.resolve();
		await oldStartup;
		expect(directories).toEqual(["/old-session", "/fresh-session"]);
		expect(stores[0]).not.toBe(stores[1]);
		expect(stores[1]).toBe(current);
		expect(current.get("quotas.linePlacement")).toBe(placement);
		expect(fixture.notices).toEqual([]);
		expect(start).toHaveBeenCalledTimes(1);
	} finally {
		release.resolve();
		await fixture.run("session_shutdown", fresh);
		start.mockRestore();
		capture.mockRestore();
		migration.mockRestore();
	}
});

test("a nested startup during owner abort keeps the newest emission in control", async () => {
	const fixture = lifecycleFixture();
	const second = { ...fixture.ctx, model: { ...fixture.model, id: "second" } };
	const newest = { ...fixture.ctx, model: { ...fixture.model, id: "newest" } };
	let deps: AuthCommandDeps | undefined;
	let replacement: Promise<void> | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		const signal = deps?.signal?.();
		if (!signal) throw new Error("Missing session signal");
		signal.addEventListener(
			"abort",
			() => {
				replacement = fixture.run("session_start", newest);
			},
			{ once: true },
		);
		await fixture.run("session_start", second);
		if (!replacement) throw new Error("Nested replacement did not start");
		await replacement;
		const token = await request(fixture.bus, "tokens", "query", { refresh: true }, (v) => v);
		expect(token).toMatchObject({ ok: true, report: { model: "newest" } });
	} finally {
		if (replacement) await replacement;
		await fixture.run("session_shutdown", newest);
		start.mockRestore();
		capture.mockRestore();
	}
});

test("an old physical runtime cannot acquire replacement session hooks", async () => {
	const fixture = lifecycleFixture();
	const oldRuntime = { ...fixture.runtime };
	const freshRuntime = { ...fixture.runtime };
	const old = {
		...fixture.ctx,
		cwd: "/old-session",
		modelRegistry: { ...fixture.ctx.modelRegistry, runtime: oldRuntime },
	};
	const fresh = {
		...fixture.ctx,
		cwd: "/fresh-session",
		modelRegistry: { ...fixture.ctx.modelRegistry, runtime: freshRuntime },
	};
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start", old);
		const oldModel = { ...fixture.model, provider: "opencode" };
		oldRuntime.stream(oldModel, { messages: [] });
		const oldResponse = fixture.requests.at(-1)?.onResponse;
		const oldPayload = fixture.requests.at(-1)?.onPayload;
		if (!oldResponse || !oldPayload) throw new Error("Missing original physical hooks");
		await fixture.run("session_start", fresh);
		oldRuntime.stream(fixture.model, { messages: [] });
		const stale = fixture.requests.at(-1)?.onResponse;
		freshRuntime.stream(fixture.model, { messages: [] });
		const current = fixture.requests.at(-1)?.onResponse;
		if (!current) throw new Error("Missing replacement physical response hook");
		const original = { model: oldModel.id, messages: [{ role: "system", content: "system" }] };
		const transformed = await oldPayload(original, oldModel);
		await oldResponse({ status: 200, headers: { owner: "old" } }, oldModel);
		if (stale) await stale({ status: 200, headers: { owner: "stale" } }, fixture.model);
		await current({ status: 200, headers: { owner: "fresh" } }, fixture.model);
		expect(transformed).toEqual(original);
		expect(stale).toBeUndefined();
		expect(ingest.mock.calls).toEqual([[{ owner: "fresh" }, "test-provider", { strict: true }]]);
	} finally {
		await fixture.run("session_shutdown", fresh);
		ingest.mockRestore();
		start.mockRestore();
	}
});

test("replacement aborts an in-flight token count before its settings load finishes", async () => {
	const fixture = lifecycleFixture();
	const old = { ...fixture.ctx, model: { ...fixture.model, id: "old-model" } };
	const fresh = { ...fixture.ctx, model: { ...fixture.model, id: "fresh-model" } };
	const countEntered = Promise.withResolvers<void>();
	const countRelease = Promise.withResolvers<void>();
	const settingsEntered = Promise.withResolvers<void>();
	const settingsRelease = Promise.withResolvers<void>();
	let countSignal: AbortSignal | undefined;
	let tracked: ReturnType<typeof tokenTracker.createTokenTracker> | undefined;
	const createTracker = tokenTracker.createTokenTracker;
	const tracker = spyOn(tokenTracker, "createTokenTracker").mockImplementation((pi, options) => {
		const engine = options.engine;
		tracked = createTracker(pi, {
			...options,
			engine: {
				...engine,
				context: async (ctx, signal) => {
					if (ctx.model?.id === "old-model") {
						countSignal = signal;
						countEntered.resolve();
						await countRelease.promise;
					}
					return engine.context(ctx, signal);
				},
			},
		});
		return tracked;
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let restoreLoad = () => {};
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start", old);
		if (!tracked) throw new Error("Token tracker was not created");
		const counting = tracked.refresh();
		await countEntered.promise;
		const originalLoad = SettingsStore.prototype.load;
		const load = spyOn(SettingsStore.prototype, "load").mockImplementationOnce(async function (
			this: AppSettings,
		) {
			settingsEntered.resolve();
			await settingsRelease.promise;
			return originalLoad.call(this);
		});
		restoreLoad = () => load.mockRestore();
		const replacement = fixture.run("session_start", fresh);
		await settingsEntered.promise;
		const abortedBeforeReplacementLoaded = countSignal?.aborted;
		countRelease.resolve();
		await counting;
		settingsRelease.resolve();
		await replacement;
		expect(abortedBeforeReplacementLoaded).toBe(true);
		const report = await request(fixture.bus, "tokens", "query", { refresh: true }, (v) => v);
		expect(report).toMatchObject({ ok: true, report: { model: "fresh-model" } });
	} finally {
		countRelease.resolve();
		settingsRelease.resolve();
		await fixture.run("session_shutdown", fresh);
		restoreLoad();
		tracker.mockRestore();
		start.mockRestore();
	}
});

test("replacement aborts an in-flight quota startup before its settings load finishes", async () => {
	const fixture = lifecycleFixture();
	const quotaEntered = Promise.withResolvers<void>();
	const quotaRelease = Promise.withResolvers<void>();
	const settingsEntered = Promise.withResolvers<void>();
	const settingsRelease = Promise.withResolvers<void>();
	let oldQuotaSignal: AbortSignal | undefined;
	let restoreSync = () => {};
	let starts = 0;
	const originalStart = QuotaEngine.prototype.start;
	const start = spyOn(QuotaEngine.prototype, "start").mockImplementation(function (
		this: QuotaEngine,
	) {
		if (++starts === 1) {
			const sync = spyOn(this.cache, "sync").mockImplementationOnce(async (_force, signal) => {
				oldQuotaSignal = signal;
				quotaEntered.resolve();
				await quotaRelease.promise;
				return false;
			});
			restoreSync = () => sync.mockRestore();
		}
		return originalStart.call(this);
	});
	let restoreLoad = () => {};
	const fresh = { ...fixture.ctx, cwd: "/fresh-session" };
	try {
		await piAuthPlus(fixture.pi);
		const oldStartup = fixture.run("session_start");
		await quotaEntered.promise;
		const originalLoad = SettingsStore.prototype.load;
		const load = spyOn(SettingsStore.prototype, "load").mockImplementationOnce(async function (
			this: AppSettings,
		) {
			settingsEntered.resolve();
			await settingsRelease.promise;
			return originalLoad.call(this);
		});
		restoreLoad = () => load.mockRestore();
		const replacement = fixture.run("session_start", fresh);
		await settingsEntered.promise;
		const abortedBeforeReplacementLoaded = oldQuotaSignal?.aborted;
		quotaRelease.resolve();
		await oldStartup;
		settingsRelease.resolve();
		await replacement;
		expect(abortedBeforeReplacementLoaded).toBe(true);
		expect(starts).toBe(2);
	} finally {
		quotaRelease.resolve();
		settingsRelease.resolve();
		await fixture.run("session_shutdown", fresh);
		restoreLoad();
		restoreSync();
		start.mockRestore();
	}
});

for (const area of ["tokens", "quotas"] as const) {
	test(`replacement during ${area} ready disposes the superseded bus registration`, async () => {
		const fixture = lifecycleFixture();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const fresh = { ...fixture.ctx, cwd: "/fresh-session" };
		let replacement: Promise<void> | undefined;
		const lineStarts: string[] = [];
		const tokenEvents: unknown[] = [];
		fixture.bus.on(channelName("tokens", "context"), (payload) => tokenEvents.push(payload));
		const createLine = quotaLine.createQuotaLine;
		const line = spyOn(quotaLine, "createQuotaLine").mockImplementation((...args) => {
			const created = createLine(...args);
			return {
				...created,
				start: (ctx) => {
					if (!("cwd" in ctx) || typeof ctx.cwd !== "string") throw new Error("Missing cwd");
					lineStarts.push(ctx.cwd);
					created.start(ctx);
				},
			};
		});
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		let restoreLoad = () => {};
		try {
			await piAuthPlus(fixture.pi);
			const originalLoad = SettingsStore.prototype.load;
			let loads = 0;
			const load = spyOn(SettingsStore.prototype, "load").mockImplementation(async function (
				this: AppSettings,
			) {
				if (++loads === 2) {
					entered.resolve();
					await release.promise;
				}
				return originalLoad.call(this);
			});
			restoreLoad = () => load.mockRestore();
			fixture.bus.on(channelName(area, "ready"), () => {
				if (!replacement) replacement = fixture.run("session_start", fresh);
			});
			const oldStartup = fixture.run("session_start");
			await entered.promise;
			await oldStartup;
			const stale = await request(fixture.bus, area, "query", {}, (value) => value, {
				timeoutMs: 20,
			});
			release.resolve();
			if (!replacement) throw new Error("Replacement did not start during ready");
			await replacement;
			let replies = 0;
			const off = fixture.bus.on(`${channelName(area, "query")}:reply`, () => replies++);
			const current = await request(fixture.bus, area, "query", {}, (value) => value);
			off();
			expect({ stale, current, replies, lineStarts, tokenEvents }).toMatchObject({
				stale: undefined,
				current: { ok: true },
				replies: 1,
				lineStarts: ["/fresh-session"],
				tokenEvents: [],
			});
		} finally {
			release.resolve();
			if (replacement) await replacement;
			await fixture.run("session_shutdown", fresh);
			restoreLoad();
			start.mockRestore();
			line.mockRestore();
		}
	});
}

test("a startup superseded during catalog access cannot register groups or release coordination", async () => {
	const originalArgv = [...process.argv];
	const originalOffline = process.env["PI_OFFLINE"];
	process.argv.push("--mode", "rpc");
	process.env["PI_OFFLINE"] = "0";
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	const oldCatalog = [fixture.model];
	const freshCatalog = [{ ...fixture.model, id: "fresh" }];
	const refresh = async () => ({ errors: new Map(), aborted: false });
	const oldRuntime = { ...fixture.runtime, refresh };
	const freshRuntime = { ...fixture.runtime, refresh };
	const ready: unknown[] = [];
	const coordinator = spyOn(startupCoordinator, "installStartupCoordinator").mockReturnValue({
		ready: (runtime) => {
			ready.push(runtime);
			return true;
		},
		stop: () => {},
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const apply = GroupRegistrations.prototype.apply;
	let oldApplications = 0;
	const groups = spyOn(GroupRegistrations.prototype, "apply").mockImplementation(function (
		this: GroupRegistrations,
		catalog,
	) {
		if (catalog === oldCatalog) oldApplications++;
		return apply.call(this, catalog);
	});
	const fresh = {
		...fixture.ctx,
		modelRegistry: {
			...fixture.ctx.modelRegistry,
			runtime: freshRuntime,
			getAll: () => freshCatalog,
		},
	};
	let replacement: Promise<void> | undefined;
	let reads = 0;
	const old = {
		...fixture.ctx,
		modelRegistry: {
			...fixture.ctx.modelRegistry,
			runtime: oldRuntime,
			getAll: () => {
				if (++reads === 2) replacement = fixture.run("session_start", fresh);
				return oldCatalog;
			},
		},
	};
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start", old);
		if (!replacement) throw new Error("Replacement did not start during catalog access");
		await replacement;
		expect({ oldApplications, ready }).toEqual({ oldApplications: 1, ready: [freshRuntime] });
	} finally {
		if (replacement) await replacement;
		await fixture.run("session_shutdown", fresh);
		groups.mockRestore();
		start.mockRestore();
		coordinator.mockRestore();
		cleanup();
		process.argv.splice(0, process.argv.length, ...originalArgv);
		if (originalOffline === undefined) delete process.env["PI_OFFLINE"];
		else process.env["PI_OFFLINE"] = originalOffline;
	}
});

test("an old startup owner does not report post-hook group warnings", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const replacementNotices: string[] = [];
	const replacement = {
		...fixture.ctx,
		ui: { ...fixture.ctx.ui, notify: (message: string) => replacementNotices.push(message) },
	};
	let starts = 0;
	const start = spyOn(QuotaEngine.prototype, "start").mockImplementation(async () => {
		if (++starts === 1) {
			entered.resolve();
			await release.promise;
		}
	});
	const register = fixture.pi.registerVirtualModel;
	let failGroup = false;
	let lateAttempts = 0;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		if (failGroup && definition.id === "alpha") {
			lateAttempts++;
			throw new Error("old group failure");
		}
		register(definition);
	});
	try {
		await piAuthPlus(fixture.pi);
		const oldSession = fixture.run("session_start");
		await entered.promise;
		await fixture.run("session_start", replacement);
		fixture.notices.length = 0;
		replacementNotices.length = 0;
		failGroup = true;
		release.resolve();
		await oldSession;
		expect(lateAttempts).toBe(0);
		expect(fixture.notices).toEqual([]);
		expect(replacementNotices).toEqual([]);
	} finally {
		release.resolve();
		await fixture.run("session_shutdown", replacement);
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("startup and override notify once while settings return application warnings", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const register = fixture.pi.registerVirtualModel;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		if (definition.id === "alpha") throw new Error("group unavailable");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.settings || !deps.models?.details) throw new Error("Missing settings integration");
		expect(fixture.notices).toHaveLength(1);
		expect(fixture.notices[0]).toContain("Could not register group/alpha: group unavailable");
		fixture.ctx.modelRegistry.refresh = async () => ({
			errors: new Map([["synthetic", new Error("catalog unavailable")]]),
			aborted: false,
		});
		fixture.notices.length = 0;
		await deps.models.details.save("synthetic", "model", []);
		expect(fixture.notices).toHaveLength(1);
		expect(fixture.notices[0]).toContain("Model refresh for synthetic failed: catalog unavailable");
		expect(fixture.notices[0]).toContain("Could not register group/alpha: group unavailable");
		fixture.notices.length = 0;
		const outcome = await deps.settings.save("runtime", { "models.aliases": [] });
		if (!outcome.committed) throw new Error("Settings were not committed");
		expect(outcome.warnings).toEqual([
			expect.stringContaining("Model refresh for synthetic failed: catalog unavailable"),
			expect.stringContaining("Could not register group/alpha: group unavailable"),
		]);
		expect(fixture.notices).toEqual([]);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("supersession discards collected catalog and group warnings while later effects run", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture();
	fixture.catalog.push(fixture.model);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let blockTokens = false;
	let failGroup = false;
	const createTracker = tokenTracker.createTokenTracker;
	const tracker = spyOn(tokenTracker, "createTokenTracker").mockImplementation((...args) => ({
		...createTracker(...args),
		refresh: async () => {
			if (blockTokens) {
				entered.resolve();
				await release.promise;
			}
			return undefined;
		},
	}));
	const register = fixture.pi.registerVirtualModel;
	const groups = spyOn(fixture.pi, "registerVirtualModel").mockImplementation((definition) => {
		if (failGroup && definition.id === "alpha") throw new Error("old group failure");
		register(definition);
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings || !deps.models?.details)
			throw new Error("Missing settings integration");
		let calls = 0;
		fixture.ctx.modelRegistry.refresh = async () => ({
			errors:
				++calls === 1 ? new Map([["synthetic", new Error("old catalog failure")]]) : new Map(),
			aborted: false,
		});
		blockTokens = true;
		failGroup = true;
		fixture.notices.length = 0;
		const pending = deps.saveSettings("runtime", { "models.rules": ["!synthetic/*"] });
		await entered.promise;
		failGroup = false;
		await deps.models.details.save("test-provider", "model", []);
		release.resolve();
		const outcome = await pending;
		expect(outcome).toMatchObject({ committed: true, warnings: [] });
		expect(fixture.notices).toEqual([]);
	} finally {
		release.resolve();
		await fixture.run("session_shutdown");
		capture.mockRestore();
		tracker.mockRestore();
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("a superseded catalog refresh does not reapply old groups", async () => {
	const cleanup = groupSettings([]);
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	fixture.catalog.push(fixture.model);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const groups = spyOn(GroupRegistrations.prototype, "apply");
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings || !deps.models?.details)
			throw new Error("Missing settings integration");
		let refreshes = 0;
		fixture.ctx.modelRegistry.refresh = async () => {
			if (++refreshes === 1) {
				entered.resolve();
				await release.promise;
				return {
					errors: new Map([["synthetic", new Error("old refresh failure")]]),
					aborted: false,
				};
			}
			return { errors: new Map(), aborted: false };
		};
		const pending = deps.saveSettings("runtime", { "models.aliases": [] });
		await entered.promise;
		await deps.models.details.save("test-provider", "model", []);
		const refreshedGroups = groups.mock.calls.length;
		fixture.notices.length = 0;
		release.resolve();
		const outcome = await pending;
		expect(outcome).toMatchObject({ committed: true, warnings: [] });
		expect(groups.mock.calls.length).toBe(refreshedGroups);
		expect(fixture.notices).toEqual([]);
	} finally {
		release.resolve();
		await fixture.run("session_shutdown");
		capture.mockRestore();
		groups.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("a selected-model failure is reported after groups refresh", async () => {
	const cleanup = groupSettings([], "fallback");
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	fixture.catalog.push(fixture.model);
	const switching = spyOn(fixture.pi, "setModelIfCurrent").mockRejectedValue(
		new Error("selection unavailable"),
	);
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings) throw new Error("Missing settings integration");
		const outcome = await deps.saveSettings("runtime", { "models.rules": ["group/alpha"] });
		if (!outcome.committed) throw new Error("Settings were not committed");
		expect([...fixture.virtuals.keys()]).toEqual(["beta"]);
		expect(outcome.warnings).toEqual([
			expect.stringContaining("Selected model reconciliation failed: selection unavailable"),
		]);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		switching.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

test("a guarded fallback that is not applied asks for manual selection", async () => {
	const cleanup = groupSettings([], "fallback");
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	fixture.catalog.push(fixture.model);
	const switching = spyOn(fixture.pi, "setModelIfCurrent").mockResolvedValue(false);
	const legacy = spyOn(fixture.pi, "setModel");
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings) throw new Error("Missing settings saver");
		fixture.notices.length = 0;
		const outcome = await deps.saveSettings("runtime", { "models.rules": ["group/alpha"] });
		expect(outcome).toMatchObject({ committed: true, warnings: [] });
		expect(switching).toHaveBeenCalledTimes(1);
		expect(legacy).not.toHaveBeenCalled();
		expect(fixture.notices).toEqual([
			"group/alpha is hidden by model rules; automatic fallback was not applied. Use /model to select a visible model.",
		]);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		start.mockRestore();
		legacy.mockRestore();
		switching.mockRestore();
		cleanup();
	}
});

test("a cancelled fallback without candidates emits no stale warning", async () => {
	const cleanup = groupSettings([], "fallback");
	const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
	const controller = new AbortController();
	const visibility = spyOn(CatalogVisibility.prototype, "apply").mockResolvedValue({
		signal: controller.signal,
		warnings: [],
	});
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		if (!deps?.saveSettings) throw new Error("Missing settings saver");
		fixture.ctx.modelRegistry.getAvailable = () => {
			controller.abort();
			return [];
		};
		fixture.notices.length = 0;
		const outcome = await deps.saveSettings("runtime", { "models.rules": ["group/alpha"] });
		expect(outcome).toMatchObject({ committed: true, warnings: [] });
		expect(fixture.notices).toEqual([]);
	} finally {
		await fixture.run("session_shutdown");
		capture.mockRestore();
		visibility.mockRestore();
		start.mockRestore();
		cleanup();
	}
});

for (const result of ["selected", "not-applied", "error"] as const) {
	test(`guarded override reselection reports ${result} and preserves the edit`, async () => {
		const cleanup = groupSettings([]);
		const fixture = lifecycleFixture({ provider: "test-provider", id: "model" });
		fixture.catalog.push(fixture.model);
		const select = fixture.pi.setModelIfCurrent;
		const switching = spyOn(fixture.pi, "setModelIfCurrent").mockImplementation(
			async (model, signal) => {
				if (result === "error") throw new Error("selection unavailable");
				return result === "selected" && (await select(model, signal));
			},
		);
		const legacy = spyOn(fixture.pi, "setModel");
		const apply = CatalogVisibility.prototype.apply;
		let lifetime: AbortSignal | undefined;
		const visibility = spyOn(CatalogVisibility.prototype, "apply").mockImplementation(
			async function (this: CatalogVisibility, ctx, providers, owner, store) {
				const applied = await apply.call(this, ctx, providers, owner, store);
				if (applied) lifetime = applied.signal;
				return applied;
			},
		);
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		let deps: AuthCommandDeps | undefined;
		const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation(
			(_pi, value) => {
				deps = value;
			},
		);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			if (!deps?.models?.details) throw new Error("Missing model details");
			fixture.notices.length = 0;
			await deps.models.details.save("test-provider", "model", [
				{ field: ["contextWindow"], edit: { kind: "set", value: 2000 } },
			]);
			expect(await deps.models.details.read("test-provider", "model")).toEqual({
				contextWindow: 2000,
			});
			expect(switching).toHaveBeenCalledTimes(1);
			expect(switching.mock.calls[0]?.[0]).toBe(fixture.model);
			expect(switching.mock.calls[0]?.[1]).toBe(lifetime);
			expect(lifetime?.aborted).toBe(false);
			expect(legacy).not.toHaveBeenCalled();
			expect(fixture.switches).toEqual(result === "selected" ? [fixture.model] : []);
			expect(fixture.notices).toEqual(
				result === "selected"
					? []
					: result === "not-applied"
						? ["Model override saved; use /model to reselect the model and apply it."]
						: ["Model override saved, but catalog refresh failed: selection unavailable"],
			);
		} finally {
			await fixture.run("session_shutdown");
			capture.mockRestore();
			visibility.mockRestore();
			start.mockRestore();
			legacy.mockRestore();
			switching.mockRestore();
			cleanup();
		}
	});
}

for (const source of ["settings", "override"] as const) {
	test(`a deferred ${source} selection cannot replace a newer model`, async () => {
		const cleanup = groupSettings([], "fallback");
		const fixture = lifecycleFixture(
			source === "settings"
				? { provider: "group", id: "alpha" }
				: { provider: "test-provider", id: "model" },
		);
		fixture.catalog.push(fixture.model);
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const select = fixture.pi.setModelIfCurrent;
		const switching = spyOn(fixture.pi, "setModelIfCurrent").mockImplementation(
			async (model, signal) => {
				entered.resolve();
				await release.promise;
				return select(model, signal);
			},
		);
		const legacy = spyOn(fixture.pi, "setModel");
		const apply = CatalogVisibility.prototype.apply;
		let lifetime: AbortSignal | undefined;
		const visibility = spyOn(CatalogVisibility.prototype, "apply").mockImplementation(
			async function (this: CatalogVisibility, ctx, providers, owner, store) {
				const applied = await apply.call(this, ctx, providers, owner, store);
				if (applied) lifetime = applied.signal;
				return applied;
			},
		);
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		let deps: AuthCommandDeps | undefined;
		const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation(
			(_pi, value) => {
				deps = value;
			},
		);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			if (!deps?.saveSettings || !deps.models?.details)
				throw new Error("Missing settings integration");
			const pending =
				source === "settings"
					? deps.saveSettings("runtime", { "models.rules": ["group/alpha"] })
					: deps.models.details.save("test-provider", "model", [
							{ field: ["contextWindow"], edit: { kind: "set", value: 2000 } },
						]);
			await entered.promise;
			const selectionSignal = switching.mock.calls[0]?.[1];
			expect(selectionSignal).toBe(lifetime);
			expect(selectionSignal?.aborted).toBe(false);
			const replacement = { ...fixture.model, id: "manual-choice" };
			fixture.ctx.model = replacement;
			if (source === "settings") await deps.models.details.save("test-provider", "model", []);
			else await deps.saveSettings("runtime", { "models.rules": [] });
			expect(selectionSignal?.aborted).toBe(true);
			fixture.notices.length = 0;
			release.resolve();
			const outcome = await pending;
			if (source === "settings") expect(outcome).toMatchObject({ committed: true, warnings: [] });
			else
				expect(await deps.models.details.read("test-provider", "model")).toEqual({
					contextWindow: 2000,
				});
			expect(fixture.ctx.model).toBe(replacement);
			expect(fixture.switches).toEqual([]);
			expect(legacy).not.toHaveBeenCalled();
			expect(fixture.notices).toEqual([]);
		} finally {
			release.resolve();
			await fixture.run("session_shutdown");
			capture.mockRestore();
			visibility.mockRestore();
			start.mockRestore();
			legacy.mockRestore();
			switching.mockRestore();
			cleanup();
		}
	});
}

for (const source of ["settings", "override"] as const) {
	test(`a superseded ${source} selection does not report failure or refresh groups again`, async () => {
		const cleanup = groupSettings([], "fallback");
		const fixture = lifecycleFixture({ provider: "group", id: "alpha" });
		fixture.catalog.push(fixture.model);
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<boolean>();
		const setModelIfCurrent = fixture.pi.setModelIfCurrent;
		let selections = 0;
		const switching = spyOn(fixture.pi, "setModelIfCurrent").mockImplementation(
			async (model, signal) => {
				if (++selections === 1) {
					entered.resolve();
					return await release.promise;
				}
				return setModelIfCurrent(model, signal);
			},
		);
		const applyGroups = GroupRegistrations.prototype.apply;
		const groups = spyOn(GroupRegistrations.prototype, "apply").mockImplementation(function (
			this: GroupRegistrations,
			catalog,
		) {
			return applyGroups.call(this, catalog);
		});
		let deps: AuthCommandDeps | undefined;
		const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation(
			(_pi, value) => {
				deps = value;
			},
		);
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			if (!deps?.saveSettings || !deps.settings || !deps.models?.details)
				throw new Error("Missing settings integration");
			const rules = ["group/*", "!group/beta"];
			if (source === "override")
				await deps.settings.store().save("runtime", { "models.rules": rules });
			const pending =
				source === "settings"
					? deps.saveSettings("runtime", { "models.rules": rules })
					: deps.models.details.save("test-provider", "model", []);
			await entered.promise;
			if (source === "settings") {
				await deps.models.details.save("test-provider", "model", []);
				expect(fixture.switches.map(({ provider, id }) => `${provider}/${id}`)).toEqual([
					"group/beta",
				]);
			} else {
				await deps.saveSettings("runtime", { "models.rules": [] });
				expect(fixture.switches).toEqual([]);
			}
			const refreshedGroups = groups.mock.calls.length;
			fixture.notices.length = 0;
			release.reject(new Error("old selection failure"));
			const outcome = await pending;
			if (source === "settings") expect(outcome).toMatchObject({ committed: true, warnings: [] });
			expect(groups.mock.calls.length).toBe(refreshedGroups);
			expect(fixture.notices).toEqual([]);
		} finally {
			release.resolve(false);
			await fixture.run("session_shutdown");
			capture.mockRestore();
			groups.mockRestore();
			switching.mockRestore();
			start.mockRestore();
			cleanup();
		}
	});
}

test("in-flight catalog warnings do not reach a replacement session", async () => {
	const { pi, run, ctx, notices } = lifecycleFixture();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const replacement = { ...ctx, modelRegistry: { ...ctx.modelRegistry } };
	let delay = false;
	ctx.modelRegistry.refresh = async () => {
		if (!delay) return { errors: new Map(), aborted: false };
		entered.resolve();
		await release.promise;
		return { errors: new Map([["synthetic", new Error("old refresh failure")]]), aborted: false };
	};
	let deps: AuthCommandDeps | undefined;
	const capture = spyOn(commandsModule, "registerAuthCommands").mockImplementation((_pi, value) => {
		deps = value;
	});
	try {
		await piAuthPlus(pi);
		await run("session_start");
		if (!deps?.saveSettings) throw new Error("Missing settings saver");
		notices.length = 0;
		delay = true;
		const pending = deps.saveSettings("runtime", { "models.aliases": [] });
		await entered.promise;
		await run("session_start", replacement);
		notices.length = 0;
		release.resolve();
		const outcome = await pending;
		expect(outcome).toMatchObject({
			committed: true,
			warnings: [expect.stringMatching(/session/i)],
		});
		expect(notices).toEqual([]);
	} finally {
		release.resolve();
		await run("session_shutdown", replacement);
		capture.mockRestore();
	}
});

for (const mode of ["environment", "flag", "online"] as const) {
	test(`${mode} startup applies quota and native-count network policy`, async () => {
		const originalArgv = [...process.argv];
		const originalOffline = process.env["PI_OFFLINE"];
		process.env["PI_OFFLINE"] = mode === "environment" ? "YeS" : "0";
		if (mode === "flag") process.argv.push("--offline");
		const offline = mode !== "online";
		const { pi, run, bus, authLookups, model, runtime, requests } = lifecycleFixture({
			provider: "claude",
			id: `test-${mode}`,
		});
		const family = FAMILIES.find((entry) => entry.id === "anthropic");
		if (!family?.tokens) throw new Error("Missing native counter family");
		const originalTokens = family.tokens;
		const counterDeps: CounterDeps[] = [];
		const counter = spyOn(family, "tokens").mockImplementation((model, deps) => {
			counterDeps.push(deps);
			return originalTokens(model, deps);
		});
		const fakeFetch = Object.assign(async () => Response.json({ input_tokens: 3 }), {
			preconnect: globalThis.fetch.preconnect,
		});
		const transport = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
		const originalStart = QuotaEngine.prototype.start;
		let engine: QuotaEngine | undefined;
		const start = spyOn(QuotaEngine.prototype, "start").mockImplementation(function (
			this: QuotaEngine,
		) {
			engine = this;
			return originalStart.call(this);
		});
		const refresh = spyOn(QuotaEngine.prototype, "refresh").mockResolvedValue(undefined);
		try {
			await piAuthPlus(pi);
			await run("session_start");
			expect(start).toHaveBeenCalledTimes(1);
			if (!engine) throw new Error("Quota engine did not start");
			await engine.tick();
			const scheduledRefreshes = refresh.mock.calls.length;

			const report = await request(bus, "tokens", "query", { refresh: true }, (value) => value);
			if (!offline) {
				expect(
					transport.mock.calls.some(([input]) =>
						String(input).includes("/v1/messages/count_tokens"),
					),
				).toBe(true);
			}
			expect(report).toMatchObject({
				ok: true,
				report: { tokens: { source: "estimate" } },
			});
			const deps = counterDeps.at(-1);
			if (!deps) throw new Error("Missing counter dependencies");
			if (offline) {
				expect(authLookups).toEqual([]);
				expect(await deps.auth("claude")).toBeUndefined();
				await expect(deps.fetch("https://example.test/count")).rejects.toThrow("offline");
				expect(transport).not.toHaveBeenCalled();
				expect(scheduledRefreshes).toBe(0);
			} else {
				expect(authLookups.length).toBeGreaterThan(0);
				expect(await deps.auth("claude")).toMatchObject({ token: "test-key" });
				expect((await deps.fetch("https://example.test/count")).ok).toBe(true);
				expect(transport).toHaveBeenCalled();
				expect(scheduledRefreshes).toBeGreaterThan(0);
			}

			refresh.mockClear();
			await run("agent_end");
			expect(refresh).not.toHaveBeenCalled();
			const physicalModel = { ...model, provider: "claude", id: `test-${mode}` };
			runtime.stream(physicalModel, { messages: [] });
			const responseHook = requests.at(-1)?.onResponse;
			if (!responseHook) throw new Error("Missing physical response hook");
			await responseHook({ status: 200, headers: {} }, physicalModel);
			await run("agent_end");
			if (offline) expect(refresh).not.toHaveBeenCalled();
			else expect(refresh).toHaveBeenCalledWith("claude", { minAgeMs: 2000 });

			refresh.mockClear();
			const response = await request(
				bus,
				"quotas",
				"refresh",
				{ providers: ["claude"], force: true },
				(value) => value,
			);
			expect(response).toMatchObject({ ok: true });
			expect(refresh).toHaveBeenCalledWith("claude", { force: true, minAgeMs: 0 });
		} finally {
			await run("session_shutdown");
			counter.mockRestore();
			transport.mockRestore();
			start.mockRestore();
			refresh.mockRestore();
			process.argv.splice(0, process.argv.length, ...originalArgv);
			if (originalOffline === undefined) delete process.env["PI_OFFLINE"];
			else process.env["PI_OFFLINE"] = originalOffline;
		}
	});
}

test("group requests apply OpenAI verbosity to the physical payload", async () => {
	const cleanup = settingsFixture({ openai: { verbosity: "high" } });
	const fixture = lifecycleFixture({ provider: "group", id: "team", api: "pi-virtual" });
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		const model = { ...fixture.model, provider: "openai", api: "openai-responses" };
		const payload = { model: model.id, input: [], text: { format: { type: "json_object" } } };
		fixture.runtime.stream(model, { messages: [] });
		const transform = fixture.requests.at(-1)?.onPayload;
		if (!transform) throw new Error("Missing physical payload hook");
		expect(await transform(payload, model)).toEqual({
			...payload,
			text: { ...payload.text, verbosity: "high" },
		});
		const override = { ...model, samplingParams: { text: { verbosity: "low" } } };
		fixture.runtime.stream(override, { messages: [] });
		const overridden = fixture.requests.at(-1)?.onPayload;
		if (!overridden) throw new Error("Missing physical override hook");
		expect(await overridden(payload, override)).toEqual({
			...payload,
			text: { ...payload.text, verbosity: "low" },
		});
		writeFileSync(
			join(process.env["PI_CODING_AGENT_DIR"] ?? "", "auth-plus.json"),
			JSON.stringify({ openai: { verbosity: "medium" } }),
		);
		await fixture.run("session_start");
		fixture.runtime.stream(model, { messages: [] });
		const updated = fixture.requests.at(-1)?.onPayload;
		if (!updated) throw new Error("Missing updated physical payload hook");
		expect(await updated(payload, model)).toEqual({
			...payload,
			text: { ...payload.text, verbosity: "medium" },
		});
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
		cleanup();
	}
});

test("group responses refresh each physical quota once and fence old sessions", async () => {
	const previousOffline = process.env["PI_OFFLINE"];
	process.env["PI_OFFLINE"] = "0";
	const fixture = lifecycleFixture({ provider: "group", id: "team", api: "pi-virtual" });
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	const refresh = spyOn(QuotaEngine.prototype, "refresh").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		await fixture.run("agent_end");
		expect(refresh).not.toHaveBeenCalled();
		for (const provider of [
			"synthetic",
			"claude",
			"openai",
			"openai-codex",
			"synthetic",
			"antigravity",
			"unknown",
		])
			await respond(fixture, provider);
		await fixture.run("agent_end");
		expect(refresh.mock.calls).toEqual([
			["synthetic", { minAgeMs: 2000 }],
			["claude", { minAgeMs: 2000 }],
			["codex", { minAgeMs: 2000 }],
			["antigravity", { minAgeMs: 2000 }],
		]);
		refresh.mockClear();
		await fixture.run("agent_end");
		expect(refresh).not.toHaveBeenCalled();
		fixture.runtime.stream({ ...fixture.model, provider: "synthetic" }, { messages: [] });
		const response = fixture.requests.at(-1)?.onResponse;
		if (!response) throw new Error("Missing physical response hook");
		await response({ status: 200, headers: {} }, { ...fixture.model, provider: "claude" });
		expect(ingest.mock.calls.at(-1)).toEqual([{}, "claude", { strict: true }]);
		await fixture.run("agent_end");
		expect(refresh.mock.calls).toEqual([["claude", { minAgeMs: 2000 }]]);
		refresh.mockClear();

		const old = await respond(fixture, "synthetic");
		await fixture.run("session_start");
		await old({ status: 200, headers: {} }, { ...fixture.model, provider: "synthetic" });
		await fixture.run("agent_end");
		expect(refresh).not.toHaveBeenCalled();
		await respond(fixture, "claude");
		await fixture.run("agent_end");
		expect(refresh.mock.calls).toEqual([["claude", { minAgeMs: 2000 }]]);

		refresh.mockClear();
		await respond(fixture, "synthetic");
		await fixture.run("session_shutdown");
		await fixture.run("session_start");
		await fixture.run("agent_end");
		expect(refresh).not.toHaveBeenCalled();
	} finally {
		await fixture.run("session_shutdown");
		start.mockRestore();
		ingest.mockRestore();
		refresh.mockRestore();
		if (previousOffline === undefined) delete process.env["PI_OFFLINE"];
		else process.env["PI_OFFLINE"] = previousOffline;
	}
});

test("agent_end contains background quota refresh rejections", async () => {
	const previousOffline = process.env["PI_OFFLINE"];
	delete process.env["PI_OFFLINE"];
	const fixture = lifecycleFixture({ provider: "group", id: "team", api: "pi-virtual" });
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
	let failed: Promise<void> | undefined;
	const refresh = spyOn(QuotaEngine.prototype, "refresh").mockImplementation(() => {
		failed = Promise.reject(new Error("EPERM: operation not permitted, rename"));
		return failed;
	});
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => {
		unhandled.push(reason);
	};
	process.on("unhandledRejection", onUnhandled);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.run("session_start");
		await respond(fixture, "claude");
		await fixture.run("agent_end");
		await failed?.catch(() => undefined);
		const settled = Promise.withResolvers<void>();
		setImmediate(settled.resolve);
		await settled.promise;
		expect(refresh).toHaveBeenCalledWith("claude", { minAgeMs: 2000 });
		expect(unhandled).toEqual([]);
	} finally {
		process.off("unhandledRejection", onUnhandled);
		await fixture.run("session_shutdown");
		start.mockRestore();
		ingest.mockRestore();
		refresh.mockRestore();
		if (previousOffline === undefined) delete process.env["PI_OFFLINE"];
		else process.env["PI_OFFLINE"] = previousOffline;
	}
});

for (const scenario of [
	{
		name: "disabled sources",
		settings: { quotas: { providers: ["cc", "oai"] } },
		offline: false,
		conflict: false,
		expected: ["claude", "codex"],
	},
	{
		name: "request refresh disabled",
		settings: { quotas: { refreshOnRequest: false } },
		offline: false,
		conflict: false,
		expected: [],
	},
	{ name: "offline", settings: {}, offline: true, conflict: false, expected: [] },
	{ name: "quota conflict", settings: {}, offline: false, conflict: true, expected: [] },
] as const) {
	test(`${scenario.name} restricts group response refresh`, async () => {
		const previousOffline = process.env["PI_OFFLINE"];
		process.env["PI_OFFLINE"] = scenario.offline ? "1" : "0";
		const cleanup = settingsFixture(scenario.settings);
		const fixture = lifecycleFixture({ provider: "group", id: "team", api: "pi-virtual" });
		const conflict = scenario.conflict
			? spyOn(fixture.pi, "getSettings").mockReturnValue({ packages: ["pi-quotas"] })
			: undefined;
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		const ingest = spyOn(QuotaEngine.prototype, "ingestHeaders").mockResolvedValue(undefined);
		const refresh = spyOn(QuotaEngine.prototype, "refresh").mockResolvedValue(undefined);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			for (const provider of ["synthetic", "claude", "openai", "openai-codex"])
				await respond(fixture, provider);
			await fixture.run("agent_end");
			expect(refresh.mock.calls).toEqual(scenario.expected.map((id) => [id, { minAgeMs: 2000 }]));
		} finally {
			await fixture.run("session_shutdown");
			conflict?.mockRestore();
			start.mockRestore();
			ingest.mockRestore();
			refresh.mockRestore();
			cleanup();
			if (previousOffline === undefined) delete process.env["PI_OFFLINE"];
			else process.env["PI_OFFLINE"] = previousOffline;
		}
	});
}

for (const scenario of [
	{ name: "enabled", providers: ["cc"], expected: ["claude"] },
	{ name: "disabled", providers: ["synthetic"], expected: [] },
] as const) {
	test(`${scenario.name} session provider fallback without physical hooks`, async () => {
		const previousOffline = process.env["PI_OFFLINE"];
		process.env["PI_OFFLINE"] = "0";
		const cleanup = settingsFixture({ quotas: { providers: scenario.providers } });
		const fixture = lifecycleFixture({ provider: "claude", id: "model" });
		Object.freeze(fixture.runtime);
		const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
		const refresh = spyOn(QuotaEngine.prototype, "refresh").mockResolvedValue(undefined);
		try {
			await piAuthPlus(fixture.pi);
			await fixture.run("session_start");
			await fixture.run("agent_end");
			expect(refresh.mock.calls).toEqual(scenario.expected.map((id) => [id, { minAgeMs: 2000 }]));
			refresh.mockClear();
			await fixture.run("session_shutdown");
			await fixture.run("agent_end");
			expect(refresh).not.toHaveBeenCalled();
		} finally {
			await fixture.run("session_shutdown");
			start.mockRestore();
			refresh.mockRestore();
			cleanup();
			if (previousOffline === undefined) delete process.env["PI_OFFLINE"];
			else process.env["PI_OFFLINE"] = previousOffline;
		}
	});
}

test("offline token reports use a locally loaded tokenizer", async () => {
	const originalOffline = process.env["PI_OFFLINE"];
	process.env["PI_OFFLINE"] = "1";
	const { pi, run, bus } = lifecycleFixture({ provider: "synthetic", id: "hf:example/local" });
	const store = defaultTokenizerStore();
	const tokenizer = { id: "example/local@cached", count: () => 7 };
	const peek = spyOn(store, "peek").mockImplementation((repo) =>
		repo === "example/local" ? tokenizer : undefined,
	);
	const load = spyOn(store, "load").mockResolvedValue(tokenizer);
	const refresh = spyOn(QuotaEngine.prototype, "refresh").mockResolvedValue(undefined);
	try {
		await piAuthPlus(pi);
		await run("session_start");
		const report = await request(bus, "tokens", "query", { refresh: true }, (value) => value);
		expect(report).toMatchObject({
			ok: true,
			report: { tokens: { source: "tokenizer", tokens: 7 } },
		});
		expect(load).toHaveBeenCalledWith("example/local");
	} finally {
		await run("session_shutdown");
		peek.mockRestore();
		load.mockRestore();
		refresh.mockRestore();
		if (originalOffline === undefined) delete process.env["PI_OFFLINE"];
		else process.env["PI_OFFLINE"] = originalOffline;
	}
});

test("a host that snapshots events per handler still loads settings, starts quotas and serves tokens", async () => {
	const cleanup = settingsFixture({ quotas: { linePlacement: 5 } });
	const fixture = lifecycleFixture({ provider: "test-provider", id: "model" });
	const start = spyOn(QuotaEngine.prototype, "start").mockResolvedValue(undefined);
	try {
		await piAuthPlus(fixture.pi);
		await fixture.runSnapshot("session_start");
		expect(start).toHaveBeenCalledTimes(1);
		expect(fixture.notices.some((notice) => notice.includes("pi-auth-plus settings"))).toBe(true);
		const token = await request(
			fixture.bus,
			"tokens",
			"query",
			{ refresh: true },
			(value) => value,
		);
		expect(token).toMatchObject({ ok: true, report: { model: fixture.model.id } });
		const quota = await request(fixture.bus, "quotas", "query", {}, (value) => value);
		expect(quota).toMatchObject({ ok: true });
	} finally {
		await fixture.runSnapshot("session_shutdown");
		start.mockRestore();
		cleanup();
	}
});
