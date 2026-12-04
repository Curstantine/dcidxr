import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { env as cfEnv } from "cloudflare:workers";
import { and, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { shareChannelEnum, sharedRelease, shareFormatKindEnum } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";
import { extractUrlHost } from "@/utils/links";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	resolveManualMessageId,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	buildFtsConfig,
	buildPostedAtCursorSql,
	getPostedAtRankNextPageParam,
	normalizeSearch,
	type PostedAtRankPageParam,
} from "./search-helpers";

import { db } from "@/db";
import { env } from "@/env";

const PAGE_SIZE = 50;

const sharingSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", ...shareFormatKindEnum.enumValues])), "all"),
};

export const sharingRouteSearchInput = z.object(sharingSearchFields);

export const fetchSharingInput = z.object({
	channel: z.enum(shareChannelEnum.enumValues),
	...sharingSearchFields,
});

export const fetchSharing = createServerFn({ method: "GET" })
	.validator(fetchSharingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: { channel, search, cursor, cursorPostedAt, cursorRank, searchType, format },
		}) => {
			const { sv, svs } = normalizeSearch(search);

			type SharingQueryArgs = NonNullable<
				Parameters<typeof db.query.sharedRelease.findMany>["0"]
			>;

			const clause: SharingQueryArgs = {
				orderBy: (t) => sql`${t.postedAt} desc, ${t.id} desc`,
				where: {
					channel,
					...(format !== "all" ? { formatKind: format } : {}),
				},
			};

			if (searchType === "all" && sv !== undefined) {
				const fts = buildFtsConfig(sv, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				if (cursor !== undefined && cursorPostedAt !== undefined) {
					clause.where = {
						...clause.where,
						RAW: (t) => buildPostedAtCursorSql(t, cursor, cursorPostedAt),
					};
				}

				if (svs !== undefined) {
					if (searchType === "artist") {
						clause.where = { ...clause.where, artist: { ilike: svs } };
					} else if (searchType === "title") {
						clause.where = { ...clause.where, title: { ilike: svs } };
					} else if (searchType === "event") {
						clause.where = { ...clause.where, event: { ilike: svs } };
					}
				}
			}

			const releases = await db.query.sharedRelease.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					channel: true,
					messageId: true,
					postedAt: true,
					authorName: true,
					title: true,
					event: true,
					artist: true,
					album: true,
					catalog: true,
					format: true,
					formatKind: true,
					genre: true,
					downloadLinks: true,
					infoLinks: true,
					images: true,
					notes: true,
				},
				where: clause.where,
				extras: clause.extras,
				orderBy: clause.orderBy,
			});

			const r2PublicUrl = env.R2_PUBLIC_URL?.replace(/\/+$/, "");

			return {
				releases: releases.map((release) => ({
					...release,
					imageKeys: release.images,
					images: r2PublicUrl
						? release.images.map((key) => `${r2PublicUrl}/${key.replace(/^\/+/, "")}`)
						: [],
				})),
			};
		},
	);

export type FetchSharingShape = Awaited<ReturnType<typeof fetchSharing>>;

export const sharingInfiniteQueryOptions = ({
	channel,
	search,
	searchType,
	format,
}: z.input<typeof fetchSharingInput>) =>
	infiniteQueryOptions({
		queryKey: ["sharedReleases", channel, search, searchType, format],
		initialPageParam: undefined as PostedAtRankPageParam,
		queryFn: ({ pageParam }) =>
			fetchSharing({
				data: {
					channel,
					search,
					searchType,
					format,
					cursor: pageParam?.cursor,
					cursorPostedAt: pageParam?.cursorPostedAt,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getPostedAtRankNextPageParam(
				lastPage.releases as Array<(typeof lastPage.releases)[number] & { rank?: number }>,
				PAGE_SIZE,
			),
	});

const ALLOWED_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/avif",
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES_PER_RELEASE = 10;
const MAX_IMAGE_DIMENSION = 1200;
const TARGET_IMAGE_BYTES = 500 * 1024;
const MAX_ANIMATED_IMAGE_BYTES = 2 * 1024 * 1024;

function isValidChannelImageKey(channel: string, key: string): boolean {
	return key.startsWith(`${channel}/`) && !key.includes("..") && !key.startsWith("/");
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

const deleteR2Keys = createServerOnlyFn(async (keys: string[]) => {
	const uniqueKeys = Array.from(new Set(keys.filter((k) => k.length > 0)));
	if (uniqueKeys.length === 0) return;

	try {
		await cfEnv.ASSETS.delete(uniqueKeys);
	} catch (error) {
		console.warn("[sharing] Failed to delete R2 objects:", uniqueKeys, error);
	}
});

export const uploadSharingImages = createServerFn({ method: "POST" })
	.validator((data: unknown) => {
		if (!(data instanceof FormData)) {
			throw new Error("Expected multipart FormData.");
		}
		return data;
	})
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: formData }) => {
		const rawChannel = formData.get("channel");
		const parsedChannel = z.enum(shareChannelEnum.enumValues).safeParse(rawChannel);
		if (!parsedChannel.success) {
			setResponseStatus(400);
			throw new Error("Invalid sharing channel.");
		}
		const channel = parsedChannel.data;

		const files = formData
			.getAll("files")
			.filter((entry): entry is File => entry instanceof File);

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

		const r2PublicUrl = env.R2_PUBLIC_URL?.replace(/\/+$/, "");
		const keys: string[] = [];
		const urls: string[] = [];

		for (const file of files) {
			const rawBytes = new Uint8Array(await file.arrayBuffer());
			const optimized = await optimizeUploadedImage(rawBytes);
			const key = `${channel}/manual/${crypto.randomUUID()}.webp`;

			await cfEnv.ASSETS.put(key, optimized, {
				httpMetadata: {
					contentType: "image/webp",
					cacheControl: "public, max-age=31536000, immutable",
				},
			});

			keys.push(key);
			urls.push(r2PublicUrl ? `${r2PublicUrl}/${key}` : key);
		}

		return { keys, urls };
	});

export const cleanupSharingImagesInput = z.object({
	channel: z.enum(shareChannelEnum.enumValues),
	keys: z.array(z.string().check(z.trim())),
});

export const cleanupSharingImages = createServerFn({ method: "POST" })
	.validator(cleanupSharingImagesInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { channel, keys } }) => {
		const safeManualKeys = keys.filter(
			(k) => k.startsWith(`${channel}/manual/`) && !k.includes(".."),
		);
		await deleteR2Keys(safeManualKeys);
		return { ok: true };
	});

const sharingIdSchema = z.number().check(z.int(), z.gte(1));

export const downloadLinkMutationInput = z.object({
	label: z.optional(z.nullable(z.string().check(z.trim()))),
	url: z.pipe(z.string().check(z.trim()), z.url("Enter a valid download URL")),
});

export const infoLinkMutationInput = z.object({
	label: z.optional(z.string().check(z.trim())),
	url: z.pipe(z.string().check(z.trim()), z.url("Enter a valid info URL")),
});

const sharingMutationFields = {
	channel: z.enum(shareChannelEnum.enumValues),
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: z.optional(z.nullable(z.string().check(z.trim()))),
	album: z.optional(z.nullable(z.string().check(z.trim()))),
	event: z.optional(z.nullable(z.string().check(z.trim()))),
	catalog: z.optional(z.nullable(z.string().check(z.trim()))),
	format: z.optional(z.nullable(z.string().check(z.trim()))),
	formatKind: z.enum(shareFormatKindEnum.enumValues),
	genre: z.optional(z.nullable(z.string().check(z.trim()))),
	authorName: z.optional(z.nullable(z.string().check(z.trim()))),
	postedAt: z.optional(z.string().check(z.trim())),
	messageId: z.optional(z.nullable(z.string().check(z.trim()))),
	downloadLinks: z.array(downloadLinkMutationInput),
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: z.optional(z.nullable(z.string().check(z.trim()))),
};

export const createSharedReleaseInput = z.object(sharingMutationFields);

export const updateSharedReleaseInput = z.object({
	id: sharingIdSchema,
	...sharingMutationFields,
});

export const deleteSharedReleaseInput = z.object({
	id: sharingIdSchema,
	channel: z.enum(shareChannelEnum.enumValues),
});

function parseSharingPostedAt(raw?: string): Date {
	if (!raw || raw.trim().length === 0) return new Date();
	const parsed = new Date(raw);
	if (Number.isNaN(parsed.getTime())) {
		setResponseStatus(400);
		throw new Error("Invalid posted date.");
	}
	return parsed;
}

function normalizeSharingLinks(data: z.infer<typeof createSharedReleaseInput>) {
	const downloadLinks = data.downloadLinks.map((link) => ({
		label: normalizeNullableText(link.label),
		url: link.url,
		host: extractUrlHost(link.url) || "link",
	}));

	const infoLinks = data.infoLinks.map((link) => ({
		label: link.label?.trim() || extractUrlHost(link.url) || link.url,
		url: link.url,
	}));

	return { downloadLinks, infoLinks };
}

function validateImageKeys(channel: string, imageKeys: string[]): string[] {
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

export const createSharedRelease = createServerFn({ method: "POST" })
	.validator(createSharedReleaseInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const postedAt = parseSharingPostedAt(data.postedAt);
		const messageId = resolveManualMessageId(data.messageId);
		const images = validateImageKeys(data.channel, data.imageKeys);
		const { downloadLinks, infoLinks } = normalizeSharingLinks(data);

		const artist = normalizeNullableText(data.artist);
		const album = normalizeNullableText(data.album);
		const event = normalizeNullableText(data.event);
		const catalog = normalizeNullableText(data.catalog);
		const format = normalizeNullableText(data.format);
		const genre = normalizeNullableText(data.genre);
		const authorName = normalizeNullableText(data.authorName);
		const notes = normalizeNullableText(data.notes);

		const metaText = [artist, album, event, catalog, genre].filter(Boolean).join(" ");
		const searchVector = buildWeightedSearchVector({
			a: data.title,
			b: metaText,
			c: notes ?? "",
		});

		try {
			const [inserted] = await db
				.insert(sharedRelease)
				.values({
					channel: data.channel,
					messageId,
					postedAt,
					authorName,
					title: data.title,
					event,
					artist,
					album,
					catalog,
					format,
					formatKind: data.formatKind,
					genre,
					downloadLinks,
					infoLinks,
					images,
					notes,
					searchVector,
				})
				.returning({ id: sharedRelease.id, title: sharedRelease.title });

			return inserted;
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A release with this Discord message ID already exists in this channel.",
			);
		}
	});

export const updateSharedRelease = createServerFn({ method: "POST" })
	.validator(updateSharedReleaseInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const [existing] = await db
			.select({
				id: sharedRelease.id,
				messageId: sharedRelease.messageId,
				images: sharedRelease.images,
			})
			.from(sharedRelease)
			.where(and(eq(sharedRelease.id, data.id), eq(sharedRelease.channel, data.channel)))
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Release not found.");
		}

		const postedAt = parseSharingPostedAt(data.postedAt);
		const messageId = resolveManualMessageId(data.messageId, existing.messageId);
		const images = validateImageKeys(data.channel, data.imageKeys);
		const { downloadLinks, infoLinks } = normalizeSharingLinks(data);

		const artist = normalizeNullableText(data.artist);
		const album = normalizeNullableText(data.album);
		const event = normalizeNullableText(data.event);
		const catalog = normalizeNullableText(data.catalog);
		const format = normalizeNullableText(data.format);
		const genre = normalizeNullableText(data.genre);
		const authorName = normalizeNullableText(data.authorName);
		const notes = normalizeNullableText(data.notes);

		const metaText = [artist, album, event, catalog, genre].filter(Boolean).join(" ");
		const searchVector = buildWeightedSearchVector({
			a: data.title,
			b: metaText,
			c: notes ?? "",
		});

		try {
			const [updated] = await db
				.update(sharedRelease)
				.set({
					messageId,
					postedAt,
					authorName,
					title: data.title,
					event,
					artist,
					album,
					catalog,
					format,
					formatKind: data.formatKind,
					genre,
					downloadLinks,
					infoLinks,
					images,
					notes,
					searchVector,
				})
				.where(and(eq(sharedRelease.id, data.id), eq(sharedRelease.channel, data.channel)))
				.returning({ id: sharedRelease.id, title: sharedRelease.title });

			const removedKeys = existing.images.filter((key) => !images.includes(key));
			if (removedKeys.length > 0) {
				await deleteR2Keys(removedKeys);
			}

			return updated;
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A release with this Discord message ID already exists in this channel.",
			);
		}
	});

export const deleteSharedRelease = createServerFn({ method: "POST" })
	.validator(deleteSharedReleaseInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id, channel } }) => {
		const [existing] = await db
			.select({ id: sharedRelease.id, images: sharedRelease.images })
			.from(sharedRelease)
			.where(and(eq(sharedRelease.id, id), eq(sharedRelease.channel, channel)))
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Release not found.");
		}

		await db
			.delete(sharedRelease)
			.where(and(eq(sharedRelease.id, id), eq(sharedRelease.channel, channel)));

		if (existing.images.length > 0) {
			await deleteR2Keys(existing.images);
		}

		return { ok: true };
	});
