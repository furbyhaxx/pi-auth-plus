/** Owns crash-safe file writes and JSON reads shared by config and cache. */
import { randomBytes } from "node:crypto";
import { renameSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface WriteOptions {
	/** File mode; secrets and caches use 0o600. */
	readonly mode?: number;
	/** Mode for created parent directories. */
	readonly dirMode?: number;
}

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 40, 80, 120, 160] as const;

/** Injectable hooks for testing platform-specific rename behavior. */
export interface RenameOptions {
	readonly platform?: NodeJS.Platform;
	readonly rename?: (from: string, to: string) => Promise<void>;
	readonly sleep?: (ms: number) => Promise<void>;
}

/** Rename `from` over `to`, retrying transient Windows sharing locks from readers or scanners. */
export async function renameReplacing(
	from: string,
	to: string,
	options: RenameOptions = {},
): Promise<void> {
	const platform = options.platform ?? process.platform;
	const renameFn = options.rename ?? rename;
	const sleepFn =
		options.sleep ??
		((ms: number) => {
			const { promise, resolve } = Promise.withResolvers<void>();
			setTimeout(resolve, ms);
			return promise;
		});
	for (let attempt = 0; ; attempt += 1) {
		try {
			await renameFn(from, to);
			return;
		} catch (error) {
			const delay = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt];
			if (
				platform !== "win32" ||
				delay === undefined ||
				!(isErrno(error, "EPERM") || isErrno(error, "EACCES") || isErrno(error, "EBUSY"))
			)
				throw error;
			await sleepFn(delay);
		}
	}
}

/** Injectable hooks for testing platform-specific synchronous rename behavior. */
export interface RenameSyncOptions {
	readonly platform?: NodeJS.Platform;
	readonly rename?: (from: string, to: string) => void;
	readonly sleep?: (ms: number) => void;
}

/** Synchronously rename `from` over `to`, retrying transient Windows sharing locks. */
export function renameReplacingSync(
	from: string,
	to: string,
	options: RenameSyncOptions = {},
): void {
	const platform = options.platform ?? process.platform;
	const renameFn = options.rename ?? renameSync;
	const sleepFn =
		options.sleep ??
		((ms: number) => {
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		});
	for (let attempt = 0; ; attempt += 1) {
		try {
			renameFn(from, to);
			return;
		} catch (error) {
			const delay = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt];
			if (
				platform !== "win32" ||
				delay === undefined ||
				!(isErrno(error, "EPERM") || isErrno(error, "EACCES") || isErrno(error, "EBUSY"))
			)
				throw error;
			sleepFn(delay);
		}
	}
}

/** Write via a sibling temp file and rename, so readers never see a partial file. */
export async function atomicWriteFile(
	path: string,
	content: string,
	options: WriteOptions = {},
): Promise<void> {
	const dir = dirname(path);
	await mkdir(dir, {
		recursive: true,
		...(options.dirMode === undefined ? {} : { mode: options.dirMode }),
	});
	const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
	try {
		await writeFile(temp, content, { encoding: "utf8", mode: options.mode ?? 0o644 });
		await renameReplacing(temp, path);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => undefined);
		throw error;
	}
}

export type JsonRead =
	| { readonly kind: "missing" }
	| { readonly kind: "ok"; readonly value: unknown }
	| { readonly kind: "malformed"; readonly reason: string };

/** Read and parse JSON; a missing file is a normal outcome, not an error. */
export async function readJsonFile(path: string): Promise<JsonRead> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (isErrno(error, "ENOENT")) return { kind: "missing" };
		throw error;
	}
	try {
		return { kind: "ok", value: JSON.parse(text) };
	} catch (error) {
		return { kind: "malformed", reason: error instanceof Error ? error.message : String(error) };
	}
}

export function isErrno(error: unknown, code: string): boolean {
	return error instanceof Error && "code" in error && error.code === code;
}
