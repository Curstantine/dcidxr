import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { shareChannelEnum, sharedRelease, shareFormatKindEnum } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	parseCreatedAt,
	resolveManualMessageId,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	buildFtsConfig,
	buildFtsMatchSql,
	buildSortConfig,
	cursorInputFields,
	getSortNextPageParam,
	normalizeSearch,
	resolveEffectiveSort,
	type SortPageParam,
	sortOptionSchema,
} from "./search-helpers";
import {
	deleteUnreferencedR2Keys,
	normalizeSharingLinks,
	resolveR2ImageUrls,
	uploadOptimizedImagesToR2,
	validateImageFiles,
	validateImageKeys,
} from "./sharing-images";
import {
	httpUrlSchema,
	infoLinkMutationInput,
	nullableTrimmedStringSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db, dbNoCache } from "@/db";

const PAGE_SIZE = 50;

const sharingRouteSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", ...shareFormatKindEnum.enumValues])), "all"),
	sort: sortOptionSchema,
};

export const sharingRouteSearchInput = z.object(sharingRouteSearchFields);

export const fetchSharingInput = z.object({
	channel: z.enum(shareChannelEnum.enumValues),
	...sharingRouteSearchFields,
	...cursorInputFields,
});

export const fetchSharing = createServerFn({ method: "GET" })
	.validator(fetchSharingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: { channel, search, cursor, cursorValue, cursorRank, searchType, format, sort },
		}) => {
			const { sv, svs } = normalizeSearch(search);
			const isFts = searchType === "all" && sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, isFts);

			type SharingQueryArgs = NonNullable<
				Parameters<typeof db.query.sharedRelease.findMany>["0"]
			>;
			type SharingTable = Parameters<
				Extract<NonNullable<SharingQueryArgs["orderBy"]>, (...args: never[]) => unknown>
			>[0];

			const clause: SharingQueryArgs = {
				where: {
					channel,
					...(format !== "all" ? { formatKind: format } : {}),
				},
			};

			if (svs !== undefined) {
				if (searchType === "artist") {
					clause.where = { ...clause.where, artist: { ilike: svs } };
				} else if (searchType === "title") {
					clause.where = { ...clause.where, title: { ilike: svs } };
				} else if (searchType === "event") {
					clause.where = { ...clause.where, event: { ilike: svs } };
				}
			}

			if (effectiveSort === "relevance") {
				const fts = buildFtsConfig(sv!, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				const sortConfig = buildSortConfig<SharingTable>(
					effectiveSort,
					(t) => ({
						id: t.id,
						name: t.title,
						createdAt: t.createdAt,
						updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
					}),
					{ cursor, cursorValue },
				);

				const rawFilters: Array<(t: SharingTable) => ReturnType<typeof sql>> = [];
				if (isFts) {
					rawFilters.push(buildFtsMatchSql<SharingTable>(sv!));
				}
				if (sortConfig.cursorWhere) {
					rawFilters.push(sortConfig.cursorWhere);
				}
				if (rawFilters.length > 0) {
					clause.where = {
						...clause.where,
						RAW: (t) =>
							sql.join(
								rawFilters.map((fn) => fn(t)),
								sql` AND `,
							),
					};
				}
				clause.extras = sortConfig.extras;
				clause.orderBy = sortConfig.orderBy;
			}

			const releases = await db.query.sharedRelease.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					channel: true,
					messageId: true,
					createdAt: true,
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

			return {
				releases: releases.map((release) => ({
					...release,
					imageKeys: release.images,
					images: resolveR2ImageUrls(release.images),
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
	sort,
}: {
	channel: z.input<typeof fetchSharingInput>["channel"];
} & z.input<typeof sharingRouteSearchInput>) => {
	const isFts = (searchType ?? "all") === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	return infiniteQueryOptions({
		queryKey: ["sharedReleases", channel, search, searchType, format, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchSharing({
				data: {
					channel,
					search,
					searchType,
					format,
					sort,
					cursor: pageParam?.cursor,
					cursorValue: pageParam?.cursorValue,
					cursorIsNull: pageParam?.cursorIsNull,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.releases as Array<
					(typeof lastPage.releases)[number] & { rank?: number; sortCursor?: string }
				>,
				PAGE_SIZE,
				effectiveSort,
				(release) => release.title,
			),
	});
};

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

		validateImageFiles(files);

		return await uploadOptimizedImagesToR2(
			files,
			() => `${channel}/manual/${crypto.randomUUID()}.webp`,
		);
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
		await deleteUnreferencedR2Keys(safeManualKeys);
		return { ok: true };
	});

const sharingIdSchema = positiveIdSchema;

export const downloadLinkMutationInput = z.object({
	label: nullableTrimmedStringSchema,
	url: httpUrlSchema("Enter a valid download URL"),
});

export { infoLinkMutationInput };

const sharingMutationFields = {
	channel: z.enum(shareChannelEnum.enumValues),
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: nullableTrimmedStringSchema,
	album: nullableTrimmedStringSchema,
	event: nullableTrimmedStringSchema,
	catalog: nullableTrimmedStringSchema,
	format: nullableTrimmedStringSchema,
	formatKind: z.enum(shareFormatKindEnum.enumValues),
	genre: nullableTrimmedStringSchema,
	authorName: nullableTrimmedStringSchema,
	createdAt: z.optional(z.string().check(z.trim())),
	messageId: nullableTrimmedStringSchema,
	downloadLinks: z.array(downloadLinkMutationInput),
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: nullableTrimmedStringSchema,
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

function prepareSharingPayload(
	data: z.infer<typeof createSharedReleaseInput>,
	existingMessageId?: string | null,
) {
	const createdAt = parseCreatedAt(data.createdAt);
	const messageId = resolveManualMessageId(data.messageId, existingMessageId);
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

	return {
		createdAt,
		messageId,
		images,
		downloadLinks,
		infoLinks,
		artist,
		album,
		event,
		catalog,
		format,
		genre,
		authorName,
		notes,
		metaText,
	};
}

export const createSharedRelease = createServerFn({ method: "POST" })
	.validator(createSharedReleaseInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const prepared = prepareSharingPayload(data);
		const searchVector = buildWeightedSearchVector({
			a: data.title,
			b: prepared.metaText,
			c: prepared.notes ?? "",
		});

		try {
			const [inserted] = await dbNoCache
				.insert(sharedRelease)
				.values({
					channel: data.channel,
					messageId: prepared.messageId,
					createdAt: prepared.createdAt,
					authorName: prepared.authorName,
					title: data.title,
					event: prepared.event,
					artist: prepared.artist,
					album: prepared.album,
					catalog: prepared.catalog,
					format: prepared.format,
					formatKind: data.formatKind,
					genre: prepared.genre,
					downloadLinks: prepared.downloadLinks,
					infoLinks: prepared.infoLinks,
					images: prepared.images,
					notes: prepared.notes,
					modifiedAt: new Date(),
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
		const [existing] = await dbNoCache
			.select({
				id: sharedRelease.id,
				messageId: sharedRelease.messageId,
				images: sharedRelease.images,
				title: sharedRelease.title,
				artist: sharedRelease.artist,
				album: sharedRelease.album,
				event: sharedRelease.event,
				catalog: sharedRelease.catalog,
				genre: sharedRelease.genre,
				notes: sharedRelease.notes,
			})
			.from(sharedRelease)
			.where(and(eq(sharedRelease.id, data.id), eq(sharedRelease.channel, data.channel)))
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Release not found.");
		}

		const prepared = prepareSharingPayload(data, existing.messageId);
		const searchChanged =
			existing.title !== data.title ||
			(existing.artist ?? null) !== prepared.artist ||
			(existing.album ?? null) !== prepared.album ||
			(existing.event ?? null) !== prepared.event ||
			(existing.catalog ?? null) !== prepared.catalog ||
			(existing.genre ?? null) !== prepared.genre ||
			(existing.notes ?? null) !== prepared.notes;

		const searchVector = searchChanged
			? buildWeightedSearchVector({
					a: data.title,
					b: prepared.metaText,
					c: prepared.notes ?? "",
				})
			: undefined;

		try {
			const [updated] = await dbNoCache
				.update(sharedRelease)
				.set({
					messageId: prepared.messageId,
					createdAt: prepared.createdAt,
					authorName: prepared.authorName,
					title: data.title,
					event: prepared.event,
					artist: prepared.artist,
					album: prepared.album,
					catalog: prepared.catalog,
					format: prepared.format,
					formatKind: data.formatKind,
					genre: prepared.genre,
					downloadLinks: prepared.downloadLinks,
					infoLinks: prepared.infoLinks,
					images: prepared.images,
					notes: prepared.notes,
					modifiedAt: new Date(),
					...(searchVector !== undefined ? { searchVector } : {}),
				})
				.where(and(eq(sharedRelease.id, data.id), eq(sharedRelease.channel, data.channel)))
				.returning({ id: sharedRelease.id, title: sharedRelease.title });

			if (!updated) {
				setResponseStatus(404);
				throw new Error("Release not found.");
			}

			const removedKeys = existing.images.filter((key) => !prepared.images.includes(key));
			if (removedKeys.length > 0) {
				await deleteUnreferencedR2Keys(removedKeys);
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
		const [deleted] = await dbNoCache
			.delete(sharedRelease)
			.where(and(eq(sharedRelease.id, id), eq(sharedRelease.channel, channel)))
			.returning({ id: sharedRelease.id, images: sharedRelease.images });

		if (!deleted) {
			setResponseStatus(404);
			throw new Error("Release not found.");
		}

		if (deleted.images.length > 0) {
			await deleteUnreferencedR2Keys(deleted.images);
		}

		return { ok: true };
	});
