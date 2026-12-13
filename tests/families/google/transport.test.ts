import { describe, expect, test } from "bun:test";
import { userAgent } from "../../../src/families/google/transport.ts";

describe("families/google/transport", () => {
	test("builds the agy 1.5.28 user agent with the observed change list", () => {
		// Observed wire UA: knowledge-base antigravity-internals wire-headers-2026-12-10.txt.
		expect(userAgent("linux", "x64")).toBe(
			"antigravity/cli/1.5.28 (aidev_client; os_type=linux; arch=amd64; cl=1040625269; auth_method=consumer)",
		);
		expect(userAgent("darwin", "arm64")).toContain("os_type=darwin; arch=arm64;");
		expect(userAgent("win32", "x64")).toContain("os_type=windows; arch=amd64;");
	});
});
