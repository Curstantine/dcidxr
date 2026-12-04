import { promises as fs } from "node:fs";
import path from "node:path";

import { wait } from "@jabascript/core";
import bmp from "@vingle/bmp-js";
import sharp, { type Raw } from "sharp";

import { readJsonFile, readOptionalJsonFile, resolvePath, writeJsonFile } from "../utils/files.ts";
import { formatError, parsePositiveIntEnv, withRetry } from "../utils/index.ts";
import { buildImageR2Key } from "../utils/r2.ts";
import type {
	ShareChannel,
	SharedAttachmentSource,
	SharingImageManifestPayload,
	SharingTransformOutputPayload,
} from "../utils/types.ts";

const MAX_DIMENSION = 1200;
const MAX_SIZE_BYTES = 500 * 1024;
const MAX_ANIMATED_SIZE_BYTES = 2 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 8;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_DOWNLOAD_ATTEMPTS = 3;
const MANIFEST_FLUSH_INTERVAL = 100;
const SHARP_LIMIT_INPUT_PIXELS = 100_000_000;

class HttpDownloadError extends Error {
	status: number;
	retryAfterMs?: number;

	constructor(status: number, message: string, retryAfterMs?: number) {
		super(message);
		this.name = "HttpDownloadError";
		this.status = status;
		this.retryAfterMs = retryAfterMs;
	}
}

function parseRetryAfterMs(headerValue: string | null): number {
	if (!headerValue) return 2_000;

	const seconds = Number(headerValue);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(30_000, Math.max(1_000, Math.ceil(seconds * 1_000)));
	}

	const timestamp = Date.parse(headerValue);
	if (!Number.isNaN(timestamp)) {
		const diff = timestamp - Date.now();
		return Math.min(30_000, Math.max(1_000, diff));
	}

	return 2_000;
}

function formatMB(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isBmpBuffer(buffer: Buffer): boolean {
	return buffer.byteLength >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d;
}

export async function optimizeImageBuffer(rawBuffer: Buffer): Promise<Buffer> {
	let inputBuffer = rawBuffer;
	let rawInput: Raw | undefined;
	let format: string;
	let width: number;
	let frameHeight: number;
	let isAnimated = false;
	let needsRotate = false;

	if (isBmpBuffer(rawBuffer)) {
		const decoded = bmp.decode(rawBuffer, true);
		if (!decoded.width || !decoded.height) {
			throw new Error("Invalid BMP metadata");
		}
		if (decoded.width * decoded.height > SHARP_LIMIT_INPUT_PIXELS) {
			throw new Error("Input image exceeds pixel limit");
		}
		inputBuffer = decoded.data;
		rawInput = {
			width: decoded.width,
			height: decoded.height,
			channels: 4,
		};
		format = "bmp";
		width = decoded.width;
		frameHeight = decoded.height;
	} else {
		const meta = await sharp(rawBuffer, {
			animated: true,
			limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
		}).metadata();

		if (!meta.format || !meta.width || !meta.height) {
			throw new Error("Invalid image metadata");
		}

		isAnimated = (meta.pages ?? 1) > 1;
		frameHeight = isAnimated
			? (meta.pageHeight ?? Math.floor(meta.height / (meta.pages ?? 1)))
			: meta.height;
		needsRotate = meta.orientation !== undefined && meta.orientation !== 1;
		format = meta.format;
		width = meta.width;
	}

	const needsResize = width > MAX_DIMENSION || frameHeight > MAX_DIMENSION;

	if (
		format === "webp" &&
		!needsResize &&
		!needsRotate &&
		rawBuffer.byteLength <= MAX_SIZE_BYTES
	) {
		return rawBuffer;
	}

	const createBasePipeline = (animated: boolean) => {
		let pipeline = rawInput
			? sharp(inputBuffer, { raw: rawInput })
			: sharp(inputBuffer, {
					animated,
					limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
				});

		if (!rawInput && needsRotate) {
			pipeline = pipeline.rotate();
		}

		if (needsResize) {
			pipeline = pipeline.resize({
				width: MAX_DIMENSION,
				height: MAX_DIMENSION,
				fit: "inside",
				withoutEnlargement: true,
			});
		}

		return pipeline;
	};

	const basePipeline = createBasePipeline(isAnimated);
	let output = await basePipeline.clone().webp({ quality: 82, effort: 4 }).toBuffer();
	if (output.byteLength > MAX_SIZE_BYTES) {
		output = await basePipeline.clone().webp({ quality: 72, effort: 4 }).toBuffer();
	}

	if (isAnimated && output.byteLength > MAX_ANIMATED_SIZE_BYTES) {
		output = await createBasePipeline(false).webp({ quality: 75, effort: 4 }).toBuffer();
	}

	return output;
}

async function downloadAttachmentBuffer(url: string): Promise<Buffer> {
	return await withRetry(
		async () => {
			const response = await fetch(url, {
				signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
			});

			if (response.ok) {
				return Buffer.from(await response.arrayBuffer());
			}

			const retryAfterHeader = response.headers.get("retry-after");
			await response.body?.cancel();

			if (response.status === 429) {
				throw new HttpDownloadError(
					429,
					"HTTP 429 Too Many Requests",
					parseRetryAfterMs(retryAfterHeader),
				);
			}

			throw new HttpDownloadError(
				response.status,
				`HTTP ${response.status} ${response.statusText}`,
			);
		},
		{
			maxAttempts: MAX_DOWNLOAD_ATTEMPTS,
			isRetryable: (error) =>
				!(error instanceof HttpDownloadError && error.status < 500 && error.status !== 429),
			onRetry: async (error) => {
				if (error instanceof HttpDownloadError && error.retryAfterMs !== undefined) {
					await wait(error.retryAfterMs);
				}
			},
		},
	);
}

async function loadManifest(
	manifestPath: string,
	channel: ShareChannel,
): Promise<SharingImageManifestPayload> {
	const parsed = await readOptionalJsonFile<SharingImageManifestPayload>(manifestPath);
	if (!parsed) {
		return { channel, images: {}, errors: {} };
	}
	return {
		channel,
		images: parsed.images ?? {},
		errors: parsed.errors ?? {},
	};
}

async function getExistingFileSize(filePath: string): Promise<number | null> {
	try {
		const stat = await fs.stat(filePath);
		return stat.isFile() && stat.size > 0 ? stat.size : null;
	} catch {
		return null;
	}
}

type DownloadTask = {
	messageId: string;
	attachment: SharedAttachmentSource;
};

export async function downloadSharingImages(
	channel: ShareChannel,
	inputArg?: string,
	outputArg?: string,
): Promise<string> {
	const inputPath = resolvePath(inputArg, `dist/${channel}/transformed.json`);
	const manifestPath = resolvePath(outputArg, `dist/${channel}/images-manifest.json`);
	const baseDir = path.dirname(manifestPath);

	const input = await readJsonFile<SharingTransformOutputPayload>(inputPath);
	if (!Array.isArray(input.releases)) {
		throw new Error("Invalid input JSON: expected top-level 'releases' array.");
	}

	const manifest = await loadManifest(manifestPath, channel);
	const tasks: DownloadTask[] = [];
	const seenKeys = new Set<string>();

	for (const release of input.releases) {
		const attachments = release.attachments ?? [];
		for (const attachment of attachments) {
			const key = buildImageR2Key(channel, release.messageId, attachment.id);
			if (seenKeys.has(key)) continue;
			seenKeys.add(key);
			tasks.push({ messageId: release.messageId, attachment });
		}
	}

	if (tasks.length === 0) {
		console.log(`No ${channel} image attachments found.`);
		await writeJsonFile(manifestPath, manifest);
		return manifestPath;
	}

	const concurrency = parsePositiveIntEnv("IMAGE_DOWNLOAD_CONCURRENCY", DEFAULT_CONCURRENCY);
	let nextIndex = 0;
	let stopRequested = false;
	let processedCount = 0;
	let downloadedCount = 0;
	let skippedCount = 0;
	let failedCount = 0;
	let manifestDirty = false;
	const createdDirs = new Set<string>();
	let flushChain: Promise<void> = Promise.resolve();

	const queueManifestFlush = (force = false) => {
		if (!manifestDirty && !force) return flushChain;
		manifestDirty = false;
		flushChain = flushChain
			.then(() => writeJsonFile(manifestPath, manifest))
			.catch((error: unknown) => {
				manifestDirty = true;
				console.warn(`Manifest flush failed: ${formatError(error)}`);
			});
		return flushChain;
	};

	const onSigint = () => {
		if (!stopRequested) {
			stopRequested = true;
			console.warn("\nSIGINT received; finishing active downloads and saving manifest...");
		}
	};
	process.on("SIGINT", onSigint);

	const worker = async (): Promise<void> => {
		while (!stopRequested) {
			const currentIndex = nextIndex;
			if (currentIndex >= tasks.length) break;
			nextIndex += 1;

			const task = tasks[currentIndex];
			const key = buildImageR2Key(channel, task.messageId, task.attachment.id);
			const shard = task.messageId.slice(-2) || "00";
			const relativeLocalPath = path.posix.join(
				"images",
				shard,
				`${task.messageId}_${task.attachment.id}.webp`,
			);
			const fullLocalPath = path.join(baseDir, relativeLocalPath);

			const existingDiskSize = await getExistingFileSize(fullLocalPath);
			if (existingDiskSize !== null) {
				if (!manifest.images[key]) {
					manifest.images[key] = {
						key,
						messageId: task.messageId,
						attachmentId: task.attachment.id,
						localPath: relativeLocalPath,
						sizeBytes: existingDiskSize,
						originalSizeBytes: task.attachment.fileSizeBytes,
					};
					delete manifest.errors[key];
					manifestDirty = true;
				}
				skippedCount += 1;
			} else {
				try {
					const rawBuffer = await downloadAttachmentBuffer(task.attachment.url);
					const optimizedBuffer = await optimizeImageBuffer(rawBuffer);

					const dir = path.dirname(fullLocalPath);
					if (!createdDirs.has(dir)) {
						await fs.mkdir(dir, { recursive: true });
						createdDirs.add(dir);
					}
					const tmpPath = `${fullLocalPath}.tmp`;
					await fs.writeFile(tmpPath, optimizedBuffer);
					await fs.rename(tmpPath, fullLocalPath);

					manifest.images[key] = {
						key,
						messageId: task.messageId,
						attachmentId: task.attachment.id,
						localPath: relativeLocalPath,
						sizeBytes: optimizedBuffer.byteLength,
						originalSizeBytes: task.attachment.fileSizeBytes || rawBuffer.byteLength,
					};
					delete manifest.errors[key];
					manifestDirty = true;
					downloadedCount += 1;
				} catch (error: unknown) {
					const reason = formatError(error);
					const status = error instanceof HttpDownloadError ? error.status : undefined;
					manifest.errors[key] = {
						key,
						messageId: task.messageId,
						attachmentId: task.attachment.id,
						url: task.attachment.url,
						reason,
						...(status !== undefined ? { status } : {}),
					};
					manifestDirty = true;
					failedCount += 1;
					console.warn(`[${key}] Failed: ${reason}`);
				}
			}

			processedCount += 1;
			if (processedCount % MANIFEST_FLUSH_INTERVAL === 0) {
				console.log(
					`[${processedCount}/${tasks.length}] ${channel} images (downloaded: ${downloadedCount}, skipped: ${skippedCount}, failed: ${failedCount})`,
				);
				if (manifestDirty) {
					await queueManifestFlush();
				}
			}
		}
	};

	try {
		const workerCount = Math.max(1, Math.min(concurrency, tasks.length));
		await Promise.all(Array.from({ length: workerCount }, () => worker()));
	} finally {
		process.off("SIGINT", onSigint);
		await queueManifestFlush(true);
	}

	let totalDiskBytes = 0;
	let totalOriginalBytes = 0;
	for (const record of Object.values(manifest.images)) {
		totalDiskBytes += record.sizeBytes;
		totalOriginalBytes += record.originalSizeBytes;
	}

	console.log(
		`Completed ${channel} image download: ${downloadedCount} downloaded, ${skippedCount} skipped, ${failedCount} failed (${Object.keys(manifest.images).length} total local images, ${formatMB(totalDiskBytes)} optimized vs ${formatMB(totalOriginalBytes)} original).`,
	);

	return manifestPath;
}
