import { describe, expect, test } from "bun:test";
import { type AssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { bundledModels } from "../../../src/families/google/catalog.ts";
import { antigravityAuth } from "../../../src/families/google/oauth.ts";
import { antigravityProject } from "../../../src/families/google/project.ts";
import { antigravityProvider, pickLevel } from "../../../src/families/google/provider.ts";

const TOKEN = "test-access-token";
const frame = (value: unknown) => `data: ${JSON.stringify({ response: value })}\r\n\r\n`;

function family(id: string) {
	const model = bundledModels().find((entry) => entry.id === id);
	if (!model) throw new Error(`${id} missing from the snapshot`);
	return model;
}

interface Sent {
	url: string;
	headers: Headers;
	body: unknown;
}

function setup(stream: (init?: RequestInit) => Response | Promise<Response>) {
	const sent: Sent[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		sent.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
		if (url.endsWith(":loadCodeAssist"))
			return Response.json({ cloudaicompanionProject: "test-project" });
		return stream(init);
	};
	const project = antigravityProject({ fetch, headers: () => ({}) });
	const provider = antigravityProvider({ auth: antigravityAuth({ fetch }), project, fetch });
	const context = normalizeContext({
		systemPrompt: "You are a coding assistant.",
		messages: [{ role: "user", content: "hi", timestamp: 1 }],
	});
	return { sent, provider, context };
}

describe("families/google/provider", () => {
	test("picks the requested level, clamps upward, then falls back to the highest", () => {
		const carbon = family("gemini-4-carbon");
		expect(pickLevel(carbon, "medium")?.id).toBe("gemini-4-carbon-medium");
		expect(pickLevel(carbon, "minimal")?.id).toBe("gemini-4-carbon-low");
		expect(pickLevel(carbon, "xhigh")?.id).toBe("gemini-4-carbon-high");
		expect(pickLevel(carbon, undefined)?.id).toBe("gemini-4-carbon-low");
		const neon = family("gemini-4-neon");
		expect(pickLevel(neon, "xhigh")?.id).toBe("gemini-4-neon-xhigh");
		const singleLevel = {
			...carbon,
			id: "gpt-oss-120b",
			thinkingLevelMap: {
				off: null,
				minimal: null,
				low: null,
				medium: "gpt-oss-120b-medium|MODEL_OPENAI_GPT_OSS_120B_MEDIUM|budget:8192",
				high: null,
				xhigh: null,
			},
		};
		expect(pickLevel(singleLevel, "low")?.id).toBe("gpt-oss-120b-medium");
		expect(pickLevel(singleLevel, "high")?.id).toBe("gpt-oss-120b-medium");
	});

	test("an OAuth turn discovers the project and sends the level's envelope with CLI headers", async () => {
		const { sent, provider, context } = setup(
			() =>
				new Response(
					frame({
						candidates: [
							{ content: { role: "model", parts: [{ text: "hello" }] }, finishReason: "STOP" },
						],
						usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
					}),
				),
		);
		const model = family("claude-opus-5-5");
		const message: AssistantMessage = await provider
			.streamSimple(model, context, {
				headers: { Authorization: `Bearer ${TOKEN}` },
				reasoning: "high",
				sessionId: "test-session",
			})
			.result();

		expect(message.stopReason).toBe("stop");
		expect(message.content).toEqual([{ type: "text", text: "hello" }]);
		expect(message.usage.cost.total).toBe(0);
		const [load, turn] = sent;
		expect(load?.url).toBe("https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist");
		expect(turn?.url).toBe(
			"https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
		);
		expect(turn?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
		expect(turn?.headers.get("user-agent")).toStartWith("antigravity/cli/1.5.28 (aidev_client;");
		expect(turn?.body).toMatchObject({
			project: "test-project",
			model: "claude-opus-5-5-high",
			requestType: "agent",
			request: {
				labels: { model_enum: "MODEL_PLACEHOLDER_M402" },
				generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } },
			},
		});
	});

	test("HTTP and login failures become error turns with a recovery", async () => {
		const { provider, context } = setup(() =>
			Response.json(
				{
					error: {
						code: 429,
						status: "RESOURCE_EXHAUSTED",
						message: "quota",
						details: [{ reason: "RATE_LIMIT_EXCEEDED" }, { retryDelay: "7s" }],
					},
				},
				{ status: 429 },
			),
		);
		const model = family("gemini-4-neon");
		const limited = await provider
			.streamSimple(model, context, { headers: { Authorization: `Bearer ${TOKEN}` } })
			.result();
		expect(limited.stopReason).toBe("error");
		expect(limited.errorMessage).toContain("RATE_LIMIT_EXCEEDED");
		expect(limited.errorMessage).not.toContain(TOKEN);
		expect(limited.errorMessage).not.toContain("test-project");

		const anonymous = await provider.streamSimple(model, context, {}).result();
		expect(anonymous.stopReason).toBe("error");
		expect(anonymous.errorMessage).toContain("/login antigravity");
	});

	test("Pi's request hooks see the turn, and a replaced payload is what goes out", async () => {
		const { sent, provider, context } = setup(
			() =>
				new Response(
					frame({ candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] }),
					{ headers: { "x-test": "1" } },
				),
		);
		const statuses: [number, string | undefined][] = [];
		const message = await provider
			.streamSimple(family("gemini-4-neon"), context, {
				headers: { Authorization: `Bearer ${TOKEN}` },
				onPayload: (payload) => ({ ...(payload as object), patched: true }),
				onResponse: (response) => {
					statuses.push([response.status, response.headers["x-test"]]);
				},
			})
			.result();

		expect(message.stopReason).toBe("stop");
		expect(sent.at(-1)?.body).toMatchObject({ project: "test-project", patched: true });
		expect(statuses).toEqual([[200, "1"]]);
	});

	test("a backend that stops answering fails the turn after timeoutMs instead of hanging", async () => {
		const options = { headers: { Authorization: `Bearer ${TOKEN}` }, timeoutMs: 50 };
		const silent = setup(
			(init) =>
				new Promise<Response>((_, reject) =>
					init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
				),
		);
		const noHeaders = await silent.provider
			.streamSimple(family("gemini-4-neon"), silent.context, options)
			.result();
		expect(noHeaders.stopReason).toBe("error");
		expect(noHeaders.errorMessage).toContain("RESPONSE_TIMEOUT");

		const stalled = setup(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							const first = frame({ candidates: [{ content: { parts: [{ text: "par" }] } }] });
							controller.enqueue(new TextEncoder().encode(first));
						},
					}),
				),
		);
		const midStream = await stalled.provider
			.streamSimple(family("gemini-4-neon"), stalled.context, options)
			.result();
		expect(midStream.stopReason).toBe("error");
		expect(midStream.errorMessage).toContain("STREAM_STALLED");
	});
});
