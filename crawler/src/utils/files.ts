import { promises as fs } from "node:fs";
import path from "node:path";

import { formatError } from "./index.ts";

export function resolvePath(arg: string | undefined, defaultRelativePath: string): string {
	return path.resolve(process.cwd(), arg ?? defaultRelativePath);
}

export function parseJson<T>(raw: string, filePath: string): T {
	try {
		return JSON.parse(raw) as T;
	} catch (error: unknown) {
		throw new Error(`Invalid JSON in ${filePath}: ${formatError(error)}`);
	}
}

export async function readJsonFile<T>(filePath: string): Promise<T> {
	const raw = await fs.readFile(filePath, "utf8");
	return parseJson<T>(raw, filePath);
}

export async function readOptionalJsonFile<T>(filePath: string): Promise<T | null> {
	try {
		return await readJsonFile<T>(filePath);
	} catch (error: unknown) {
		if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
			return null;
		}
		throw error;
	}
}

export async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	const tmpPath = `${filePath}.${process.pid}.tmp`;
	await fs.writeFile(tmpPath, `${JSON.stringify(value)}\n`);
	await fs.rename(tmpPath, filePath);
}
