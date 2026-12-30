import { createServerOnlyFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { env as cfEnv } from "cloudflare:workers";
import { sql } from "drizzle-orm";

import {
	collectionRelease,
	sharedRelease,
	sharedReleaseSubmission,
	uploadRequest,
} from "db/schema";

import { extractUrlHost } from "@/utils/links";

import { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES_PER_RELEASE } from "@/types/sharing";

import { normalizeNullableText } from "./mutation-helpers";
import { normalizeInfoLinks } from "./validation-helpers";

import { db } from "@/db";
import { env } from "@/env";

const MAX_IMAGE_DIMENSION = 1200;
const TARGET_IMAGE_BYTES = 500 * 1024;
const MAX_ANIMATED_IMAGE_BYTES = 2 * 1024 * 1024;
const CONTENT_ADDRESSED_KEY_RE = /^covers\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/;

export function isContentAddressedImageKey(key: string): boolean {
	return CONTENT_ADDRESSED_KEY_RE.test(key);
}

export function buildContentAddressedImageKey(sha256Hex: string): string {
	return `covers/${sha256Hex.slice(0, 2)}/${sha256Hex}.webp`;
}

async function computeSha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
	const buffer = bytes instanceof Uint8Array ? new Uint8Array(bytes).buffer : bytes;
	const digest = await crypto.subtle.digest("SHA-256", buffer);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function isValidChannelImageKey(channel: string, key: string): boolean {
	return (
		(isContentAddressedImageKey(key) ||
			key.startsWith(`${channel}/`) ||
			key.startsWith("submissions/") ||
			key.startsWith("requests/")) &&
		!key.includes("..") &&
		!key.startsWith("/")
	);
}

export function isOwnedScopedImageKey(
	scope: "submissions" | "requests",
	userId: string,
	key: string,
): boolean {
	return key.startsWith(`${scope}/${userId}/`) && !key.includes("..") && !key.startsWith("/");
}

export function validateUserScopedImageKeys(
	scope: "submissions" | "requests",
	userId: string,
	imageKeys: string[],
	existingKeys: string[] = [],
): string[] {
	const cleaned = imageKeys.filter((k) => k.length > 0);
	if (cleaned.length > MAX_IMAGES_PER_RELEASE) {
		setResponseStatus(400);
		throw new Error(`At most ${MAX_IMAGES_PER_RELEASE} cover images are allowed.`);
	}
	const existingSet = new Set(existingKeys);
	for (const key of cleaned) {
		if (
			!existingSet.has(key) &&
			!isContentAddressedImageKey(key) &&
			!isOwnedScopedImageKey(scope, userId, key)
		) {
			setResponseStatus(403);
			throw new Error("Invalid cover image reference.");
		}
	}
	return cleaned;
}

export function resolveR2ImageUrls(keys: string[]): string[] {
	const r2PublicUrl = env.R2_PUBLIC_URL?.replace(/\/+$/, "");
	if (!r2PublicUrl) return [];
	return keys.map((key) => `${r2PublicUrl}/${key.replace(/^\/+/, "")}`);
}

export function extractFormDataFiles(formData: FormData): File[] {
	return formData.getAll("files").filter((entry): entry is File => entry instanceof File);
}

export function validateImageFiles(files: File[]): void {
	if (files.length === 0 || files.length > MAX_IMAGES_PER_RELEASE) {
		setResponseStatus(400);
		throw new Error(`Select between 1 and ${MAX_IMAGES_PER_RELEASE} image files.`);
	}

	for (const file of files) {
		if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
			setResponseStatus(400);
			throw new Error(`Unsupported image type: ${file.type || "unknown"}.`);
		}
		if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
			setResponseStatus(400);
			throw new Error(`Image "${file.name}" must be between 1 byte and 10 MB.`);
		}
	}
}

export function normalizeSharingLinks(data: {
	downloadLinks: Array<{ label?: string | null; url: string }>;
	infoLinks: Array<{ label?: string; url: string }>;
}) {
	const downloadLinks = data.downloadLinks.map((link) => ({
		label: normalizeNullableText(link.label),
		url: link.url,
		host: extractUrlHost(link.url) || "link",
	}));

	const infoLinks = normalizeInfoLinks(data.infoLinks);

	return { downloadLinks, infoLinks };
}

export function validateImageKeys(channel: string, imageKeys: string[]): string[] {
	const cleaned = imageKeys.filter((k) => k.length > 0);
	if (cleaned.length > MAX_IMAGES_PER_RELEASE) {
		setResponseStatus(400);
		throw new Error(`At most ${MAX_IMAGES_PER_RELEASE} cover images are allowed.`);
	}
	for (const key of cleaned) {
		if (!isValidChannelImageKey(channel, key)) {
			setResponseStatus(400);
			throw new Error(`Invalid image key for channel ${channel}.`);
		}
	}
	return cleaned;
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		},
	});
}

const optimizeUploadedImage = createServerOnlyFn(
	async (rawBytes: Uint8Array): Promise<Uint8Array | ArrayBuffer> => {
		const info = await cfEnv.IMAGES.info(bytesToStream(rawBytes));
		if (info.format === "image/svg+xml" || !("width" in info)) {
			setResponseStatus(400);
			throw new Error("Unsupported image format.");
		}

		const needsResize = info.width > MAX_IMAGE_DIMENSION || info.height > MAX_IMAGE_DIMENSION;

		if (
			info.format === "image/webp" &&
			!needsResize &&
			rawBytes.byteLength <= TARGET_IMAGE_BYTES
		) {
			return rawBytes;
		}

		const encodeWebp = async (quality: number, anim: boolean): Promise<ArrayBuffer> => {
			let pipeline = cfEnv.IMAGES.input(bytesToStream(rawBytes));
			if (needsResize) {
				pipeline = pipeline.transform({
					width: MAX_IMAGE_DIMENSION,
					height: MAX_IMAGE_DIMENSION,
					fit: "scale-down",
				});
			}

			const result = await pipeline.output({
				format: "image/webp",
				quality,
				anim,
			});

			return await result.response().arrayBuffer();
		};

		let output = await encodeWebp(82, true);
		if (output.byteLength > TARGET_IMAGE_BYTES) {
			output = await encodeWebp(72, true);
		}

		if (
			(info.format === "image/gif" || info.format === "image/webp") &&
			output.byteLength > MAX_ANIMATED_IMAGE_BYTES
		) {
			output = await encodeWebp(75, false);
		}

		return output;
	},
);

export const deleteUnreferencedR2Keys = createServerOnlyFn(async (keys: string[]) => {
	const uniqueKeys = Array.from(new Set(keys.filter((k) => k.length > 0)));
	if (uniqueKeys.length === 0) return;

	try {
		const keysArray = sql`ARRAY[${sql.join(
			uniqueKeys.map((k) => sql`${k}`),
			sql`, `,
		)}]::text[]`;

		const result = await db.execute<{ key: string }>(sql`
			SELECT DISTINCT key FROM (
				SELECT unnest(${sharedRelease.images}) AS key
				FROM ${sharedRelease}
				WHERE ${sharedRelease.images} && ${keysArray}
				UNION ALL
				SELECT unnest(${sharedReleaseSubmission.images}) AS key
				FROM ${sharedReleaseSubmission}
				WHERE ${sharedReleaseSubmission.status} IN ('pending', 'approved')
				  AND ${sharedReleaseSubmission.images} && ${keysArray}
				UNION ALL
				SELECT unnest(${uploadRequest.images}) AS key
				FROM ${uploadRequest}
				WHERE ${uploadRequest.images} && ${keysArray}
				UNION ALL
				SELECT unnest(${collectionRelease.images}) AS key
				FROM ${collectionRelease}
				WHERE ${collectionRelease.images} && ${keysArray}
			) AS refs
			WHERE key = ANY(${keysArray})
		`);

		const stillReferenced = new Set(result.rows.map((row) => row.key));
		const unreferenced = uniqueKeys.filter((k) => !stillReferenced.has(k));
		if (unreferenced.length === 0) return;

		await cfEnv.ASSETS.delete(unreferenced);
	} catch (error) {
		console.warn("[sharing] Failed to delete R2 objects:", uniqueKeys, error);
	}
});

export const uploadOptimizedImagesToR2 = createServerOnlyFn(
	async (files: File[]): Promise<{ keys: string[]; urls: string[] }> => {
		const r2PublicUrl = env.R2_PUBLIC_URL?.replace(/\/+$/, "");
		const keys = Array.from<string>({ length: files.length });
		const urls = Array.from<string>({ length: files.length });
		const createdKeys: string[] = [];
		const inFlight = new Map<string, Promise<void>>();

		const UPLOAD_CONCURRENCY = 3;
		let nextIdx = 0;

		try {
			await Promise.all(
				Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, async () => {
					while (true) {
						const current = nextIdx++;
						if (current >= files.length) return;
						const file = files[current];
						const rawBytes = new Uint8Array(await file.arrayBuffer());
						const optimized = await optimizeUploadedImage(rawBytes);
						const hash = await computeSha256Hex(optimized);
						const key = buildContentAddressedImageKey(hash);

						let uploadPromise = inFlight.get(key);
						if (!uploadPromise) {
							uploadPromise = (async () => {
								const existing = await cfEnv.ASSETS.head(key);
								if (!existing) {
									await cfEnv.ASSETS.put(key, optimized, {
										httpMetadata: {
											contentType: "image/webp",
											cacheControl: "public, max-age=31536000, immutable",
										},
									});
									createdKeys.push(key);
								}
							})();
							inFlight.set(key, uploadPromise);
						}
						await uploadPromise;

						keys[current] = key;
						urls[current] = r2PublicUrl ? `${r2PublicUrl}/${key}` : key;
					}
				}),
			);
		} catch (error) {
			if (createdKeys.length > 0) {
				await deleteUnreferencedR2Keys(createdKeys);
			}
			throw error;
		}

		return { keys, urls };
	},
);
