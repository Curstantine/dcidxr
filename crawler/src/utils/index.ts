import { wait } from "@jabascript/core";

import { normalizeString } from "./strings.ts";

export function formatError(error: unknown): string {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message;
	}

	return String(error);
}

export function formatDuration(ms: number): string {
	const units = [
		{ name: "hr", ms: 3_600_000 },
		{ name: "min", ms: 60_000 },
		{ name: "s", ms: 1_000 },
		{ name: "ms", ms: 1 },
	] as const;

	for (const unit of units) {
		if (ms >= unit.ms) {
			const value = ms / unit.ms;
			return `${Number.isInteger(value) ? value : value.toFixed(1)} ${unit.name}`;
		}
	}
	return `${ms.toFixed(2)} ms`;
}

export function normalizeNodeName(name: string | null | undefined, fallback = "Unknown"): string {
	return normalizeString(name) ?? fallback;
}

export function parsePositiveIntEnv(name: string, fallback: number): number {
	const raw = Number(process.env[name]);
	return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

export async function withRetry<T>(
	fn: () => Promise<T>,
	options: {
		maxAttempts: number;
		baseDelayMs?: number;
		isRetryable?: (error: unknown) => boolean;
		onRetry?: (error: unknown, nextAttempt: number, delayMs: number) => void;
	},
): Promise<T> {
	const { maxAttempts, baseDelayMs = 750, isRetryable = () => true, onRetry } = options;

	for (let attempt = 1; ; attempt += 1) {
		try {
			return await fn();
		} catch (error: unknown) {
			if (attempt >= maxAttempts || !isRetryable(error)) {
				throw error;
			}
			const jitter = Math.floor(Math.random() * 250);
			const delayMs = baseDelayMs * 2 ** (attempt - 1) + jitter;
			onRetry?.(error, attempt + 1, delayMs);
			await wait(delayMs);
		}
	}
}

export async function mapWithConcurrency<TInput, TOutput>(
	values: TInput[],
	concurrency: number,
	retryCount: number,
	mapper: (value: TInput, index: number) => Promise<TOutput>,
	isRetryable: (error: unknown) => boolean = () => true,
): Promise<TOutput[]> {
	if (values.length === 0) return [];

	const results: TOutput[] = Array.from(
		{ length: values.length },
		() => null as unknown as TOutput,
	);
	let nextIndex = 0;
	let hasFailed = false;

	const worker = async (): Promise<void> => {
		while (nextIndex < values.length && !hasFailed) {
			const currentIndex = nextIndex;
			nextIndex += 1;

			let attempts = 0;
			while (true) {
				try {
					results[currentIndex] = await mapper(values[currentIndex], currentIndex);
					break;
				} catch (error) {
					const message = formatError(error);

					if (attempts < retryCount && !hasFailed && isRetryable(error)) {
						attempts += 1;
						console.warn(
							`[mapWithConcurrency] Mapper failed at index ${currentIndex}. Retrying (attempt ${attempts}/${retryCount})...\n` +
								`Error: ${message}`,
						);

						await wait(1000);
					} else {
						hasFailed = true;
						throw new Error(
							`[mapWithConcurrency] Failed at index ${currentIndex}: ${message}`,
							{ cause: error },
						);
					}
				}
			}
		}
	};

	const workerCount = Math.max(1, Math.min(concurrency, values.length));
	await Promise.all(Array.from({ length: workerCount }, () => worker()));

	return results;
}

export function dedupeByKey<T>(values: T[], getKey: (value: T) => string): T[] {
	const seen = new Set<string>();
	const deduped: T[] = [];

	for (const value of values) {
		const key = getKey(value);
		if (seen.has(key)) continue;

		seen.add(key);
		deduped.push(value);
	}

	return deduped;
}

export function* chunkIter<T>(values: T[], size: number): Generator<T[]> {
	if (size <= 0) throw new Error("Chunk size must be greater than 0");

	for (let i = 0; i < values.length; i += size) {
		yield values.slice(i, i + size);
	}
}

export function bToMB(sizeBytes: number): number {
	if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return 0;
	return Math.max(1, Math.ceil(sizeBytes / (1024 * 1024)));
}
