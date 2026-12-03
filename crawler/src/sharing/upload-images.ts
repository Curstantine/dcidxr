import { promises as fs } from "node:fs";
import path from "node:path";

import { wait } from "@jabascript/core";

import { readJsonFile, resolvePath, writeJsonFile } from "../utils/files.ts";
import { formatError } from "../utils/index.ts";
import {
	buildImageR2Key,
	createR2Client,
	listR2KeysByPrefix,
	uploadR2Object,
} from "../utils/r2.ts";
import type {
	DownloadedImageRecord,
	ShareChannel,
	SharingImageManifestPayload,
	SharingImagesIndexPayload,
	SharingTransformOutputPayload,
} from "../utils/types.ts";

const DEFAULT_CONCURRENCY = 16;
const MAX_UPLOAD_ATTEMPTS = 3;
const PROGRESS_INTERVAL = 100;

function getConcurrency(): number {
	const raw = process.env.IMAGE_UPLOAD_CONCURRENCY?.trim();
	if (!raw) return DEFAULT_CONCURRENCY;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CONCURRENCY;
}

async function loadOptionalManifest(
	manifestPath: string,
	channel: ShareChannel,
): Promise<SharingImageManifestPayload> {
	try {
		const parsed = await readJsonFile<SharingImageManifestPayload>(manifestPath);
		return {
			channel,
			images: parsed.images ?? {},
			errors: parsed.errors ?? {},
		};
	} catch (error: unknown) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
			return { channel, images: {}, errors: {} };
		}
		throw error;
	}
}

export async function uploadSharingImages(
	channel: ShareChannel,
	inputArg?: string,
	outputArg?: string,
): Promise<void> {
	const transformedPath = resolvePath(inputArg, `dist/${channel}/transformed.json`);
	const manifestPath = path.join(path.dirname(transformedPath), "images-manifest.json");
	const outputPath = resolvePath(outputArg, `dist/${channel}/images.json`);
	const baseDir = path.dirname(manifestPath);

	const { client, bucket } = createR2Client();
	const transformed = await readJsonFile<SharingTransformOutputPayload>(transformedPath);
	if (!Array.isArray(transformed.releases)) {
		throw new Error("Invalid transformed JSON: expected top-level 'releases' array.");
	}

	const manifest = await loadOptionalManifest(manifestPath, channel);
	const existingKeys = await listR2KeysByPrefix(client, bucket, `${channel}/`);
	console.log(`Found ${existingKeys.size} existing ${channel} objects in R2 bucket "${bucket}".`);

	const records = Object.values(manifest.images);
	const uploadTasks: DownloadedImageRecord[] = [];
	let skippedExistingCount = 0;

	for (const record of records) {
		if (existingKeys.has(record.key)) {
			skippedExistingCount += 1;
		} else {
			uploadTasks.push(record);
		}
	}

	let nextIndex = 0;
	let uploadedCount = 0;
	let missingLocalCount = 0;
	let failedCount = 0;
	let processedCount = 0;
	const concurrency = getConcurrency();

	const worker = async (): Promise<void> => {
		while (true) {
			const currentIndex = nextIndex;
			if (currentIndex >= uploadTasks.length) break;
			nextIndex += 1;

			const record = uploadTasks[currentIndex];
			const fullLocalPath = path.resolve(baseDir, record.localPath);

			let body: Buffer;
			try {
				body = await fs.readFile(fullLocalPath);
			} catch (error: unknown) {
				if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
					missingLocalCount += 1;
					console.warn(`[${record.key}] Missing local file ${fullLocalPath}; skipping.`);
				} else {
					failedCount += 1;
					console.warn(
						`[${record.key}] Failed reading local file: ${formatError(error)}`,
					);
				}
				processedCount += 1;
				continue;
			}

			let uploaded = false;
			let lastError: unknown;
			for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
				try {
					await uploadR2Object(client, bucket, record.key, body, "image/webp");
					uploaded = true;
					break;
				} catch (error: unknown) {
					lastError = error;
					if (attempt < MAX_UPLOAD_ATTEMPTS) {
						await wait(750 * 2 ** (attempt - 1));
					}
				}
			}

			if (uploaded) {
				existingKeys.add(record.key);
				uploadedCount += 1;
			} else {
				failedCount += 1;
				console.warn(`[${record.key}] R2 upload failed: ${formatError(lastError)}`);
			}

			processedCount += 1;
			if (processedCount % PROGRESS_INTERVAL === 0) {
				console.log(
					`[${processedCount}/${uploadTasks.length}] Uploaded ${uploadedCount} ${channel} images to R2 (failed: ${failedCount})`,
				);
			}
		}
	};

	if (uploadTasks.length > 0) {
		const workerCount = Math.max(1, Math.min(concurrency, uploadTasks.length));
		await Promise.all(Array.from({ length: workerCount }, () => worker()));
	}

	const imagesByMessageId: Record<string, string[]> = {};
	let indexedImageCount = 0;

	for (const release of transformed.releases) {
		const attachments = release.attachments ?? [];
		if (attachments.length === 0) continue;

		const keys: string[] = [];
		for (const attachment of attachments) {
			const key = buildImageR2Key(channel, release.messageId, attachment.id);
			if (existingKeys.has(key)) {
				keys.push(key);
			}
		}

		if (keys.length > 0) {
			imagesByMessageId[release.messageId] = keys;
			indexedImageCount += keys.length;
		}
	}

	const outputPayload: SharingImagesIndexPayload = {
		channel,
		imagesByMessageId,
	};
	await writeJsonFile(outputPath, outputPayload);

	console.log(
		`Completed ${channel} R2 upload: ${uploadedCount} uploaded, ${skippedExistingCount} already in R2, ${missingLocalCount} missing local, ${failedCount} failed. Indexed ${indexedImageCount} images across ${Object.keys(imagesByMessageId).length} messages to ${outputPath}`,
	);
}
