import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile, renameReplacing, renameReplacingSync } from "../../src/core/fs/index.ts";

function errno(code: string): Error & { code: string } {
	return Object.assign(new Error(`${code}: rename failed`), { code });
}

describe("core/fs", () => {
	test("retries transient Windows rename errors with backoff until success", async () => {
		const codes = ["EPERM", "EACCES", "EBUSY"];
		const delays: number[] = [];
		let attempts = 0;
		await renameReplacing("tmp", "dest", {
			platform: "win32",
			rename: async () => {
				const code = codes[attempts++];
				if (code !== undefined) throw errno(code);
			},
			sleep: async (ms) => {
				delays.push(ms);
			},
		});
		expect(attempts).toBe(4);
		expect(delays).toEqual([20, 40, 80]);
	});

	test("rethrows after exhausting Windows rename retries", async () => {
		const delays: number[] = [];
		let attempts = 0;
		await expect(
			renameReplacing("tmp", "dest", {
				platform: "win32",
				rename: async () => {
					attempts += 1;
					throw errno("EPERM");
				},
				sleep: async (ms) => {
					delays.push(ms);
				},
			}),
		).rejects.toThrow("EPERM");
		expect(attempts).toBe(6);
		expect(delays).toEqual([20, 40, 80, 120, 160]);
	});

	test("does not retry on POSIX or for non-transient errors", async () => {
		let posixAttempts = 0;
		await expect(
			renameReplacing("tmp", "dest", {
				platform: "linux",
				rename: async () => {
					posixAttempts += 1;
					throw errno("EPERM");
				},
			}),
		).rejects.toThrow("EPERM");
		expect(posixAttempts).toBe(1);

		let enoentAttempts = 0;
		await expect(
			renameReplacing("tmp", "dest", {
				platform: "win32",
				rename: async () => {
					enoentAttempts += 1;
					throw errno("ENOENT");
				},
			}),
		).rejects.toThrow("ENOENT");
		expect(enoentAttempts).toBe(1);
	});

	test("renameReplacingSync retries transient Windows errors and rethrows when exhausted or non-transient", () => {
		const codes = ["EPERM", "EACCES", "EBUSY"];
		const delays: number[] = [];
		let attempts = 0;
		renameReplacingSync("tmp", "dest", {
			platform: "win32",
			rename: () => {
				const code = codes[attempts++];
				if (code !== undefined) throw errno(code);
			},
			sleep: (ms) => {
				delays.push(ms);
			},
		});
		expect(attempts).toBe(4);
		expect(delays).toEqual([20, 40, 80]);

		const exhaustedDelays: number[] = [];
		let exhaustedAttempts = 0;
		expect(() =>
			renameReplacingSync("tmp", "dest", {
				platform: "win32",
				rename: () => {
					exhaustedAttempts += 1;
					throw errno("EBUSY");
				},
				sleep: (ms) => {
					exhaustedDelays.push(ms);
				},
			}),
		).toThrow("EBUSY");
		expect(exhaustedAttempts).toBe(6);
		expect(exhaustedDelays).toEqual([20, 40, 80, 120, 160]);

		let posixAttempts = 0;
		expect(() =>
			renameReplacingSync("tmp", "dest", {
				platform: "linux",
				rename: () => {
					posixAttempts += 1;
					throw errno("EPERM");
				},
			}),
		).toThrow("EPERM");
		expect(posixAttempts).toBe(1);

		let enoentAttempts = 0;
		expect(() =>
			renameReplacingSync("tmp", "dest", {
				platform: "win32",
				rename: () => {
					enoentAttempts += 1;
					throw errno("ENOENT");
				},
			}),
		).toThrow("ENOENT");
		expect(enoentAttempts).toBe(1);
	});

	test("atomicWriteFile writes and replaces target content", async () => {
		const dir = mkdtempSync(join(tmpdir(), "core-fs-"));
		const target = join(dir, "nested", "quotas.json");
		try {
			await atomicWriteFile(target, '{"v":1}', { mode: 0o600, dirMode: 0o700 });
			expect(readFileSync(target, "utf8")).toBe('{"v":1}');
			await atomicWriteFile(target, '{"v":2}', { mode: 0o600, dirMode: 0o700 });
			expect(readFileSync(target, "utf8")).toBe('{"v":2}');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
