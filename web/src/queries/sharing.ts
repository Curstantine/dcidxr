import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { shareChannelEnum, sharedRelease, shareFormatKindEnum } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";
import { deriveReleaseLinkStatus } from "@/utils/links";

import type { ShareLinkStatus } from "@/types/sharing";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	normalizeSharedReleaseMetadata,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	applySearchAndSort,
	buildHybridFieldMatchSql,
	cursorInputFields,
	getSortNextPageParam,
	normalizeSearch,
	type QueryTable,
	resolveEffectiveSort,
	type SearchWeight,
	type SortPageParam,
	sortOptionSchema,
	trimmedSearchSchema,
} from "./search-helpers";
import {
	deleteUnreferencedR2Keys,
	extractFormDataFiles,
	normalizeSharingLinks,
	resolveR2ImageUrls,
	uploadOptimizedImagesToR2,
	validateImageFiles,
	validateImageKeys,
} from "./sharing-images";
import {
	deletePendingSync,
	dispatchPendingSyncWorkflow,
	enqueuePendingSync,
} from "./sync-dispatch";
import {
	assertFormData,
	httpUrlSchema,
	infoLinkMutationInput,
	nullableTrimmedStringSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db } from "@/db";

const PAGE_SIZE = 50;

const sharingRouteSearchFields = {
	search: trimmedSearchSchema,
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", ...shareFormatKindEnum.enumValues])), "all"),
	linkStatus: z._default(z.optional(z.enum(["all", "available", "alive", "dead"])), "all"),
	sort: sortOptionSchema,
};

export const sharingRouteSearchInput = z.object(sharingRouteSearchFields);

const fetchSharingInput = z.object({
	channel: z.enum(shareChannelEnum.enumValues),
	...sharingRouteSearchFields,
	...cursorInputFields,
});

export const fetchSharing = createServerFn({ method: "GET" })
	.validator(fetchSharingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: {
				channel,
				search,
				cursor,
				cursorValue,
				cursorRank,
				searchType,
				format,
				linkStatus,
				sort,
			},
		}) => {
			const { sv, svs } = normalizeSearch(search);
			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);

			type SharingTable = QueryTable<typeof db.query.sharedRelease.findMany>;

			const searchWeight: SearchWeight | undefined =
				searchType === "title"
					? "a"
					: searchType === "artist"
						? "b"
						: searchType === "event"
							? "c"
							: undefined;

			let searchFilter: ((t: SharingTable) => ReturnType<typeof sql>) | undefined;
			if (sv !== undefined && svs !== undefined && searchWeight) {
				const getColumn =
					searchType === "title"
						? (t: SharingTable) => t.title
						: searchType === "artist"
							? (t: SharingTable) => t.artist
							: (t: SharingTable) => t.event;
				searchFilter = buildHybridFieldMatchSql<SharingTable>(
					sv,
					svs,
					getColumn,
					searchWeight,
				);
			}

			const sortResult = applySearchAndSort<SharingTable>({
				effectiveSort,
				searchWeight,
				searchFilter,
				sv,
				cursor,
				cursorValue,
				cursorRank,
				getColumns: (t) => ({
					id: t.id,
					name: t.title,
					createdAt: t.createdAt,
					updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
				}),
			});

			const where = {
				channel,
				...(format !== "all" ? { formatKind: format } : {}),
				...(linkStatus === "available"
					? { linkStatus: { ne: "dead" as ShareLinkStatus } }
					: {}),
				...(linkStatus === "alive"
					? { linkStatus: { in: ["alive", "partial"] as ShareLinkStatus[] } }
					: {}),
				...(linkStatus === "dead" ? { linkStatus: "dead" as ShareLinkStatus } : {}),
				...(sortResult.rawWhere ? { RAW: sortResult.rawWhere } : {}),
			};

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
					catalog: true,
					format: true,
					formatKind: true,
					genre: true,
					downloadLinks: true,
					linkStatus: true,
					infoLinks: true,
					images: true,
					notes: true,
				},
				where,
				extras: sortResult.extras,
				orderBy: sortResult.orderBy,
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
	linkStatus,
	sort,
}: {
	channel: z.input<typeof fetchSharingInput>["channel"];
} & z.input<typeof sharingRouteSearchInput>) => {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	return infiniteQueryOptions({
		queryKey: ["sharedReleases", channel, search, searchType, format, linkStatus, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchSharing({
				data: {
					channel,
					search,
					searchType,
					format,
					linkStatus,
					sort,
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.releases,
				PAGE_SIZE,
				effectiveSort,
				(release) => release.title,
			),
	});
};

export const uploadSharingImages = createServerFn({ method: "POST" })
	.validator(assertFormData)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: formData }) => {
		const rawChannel = formData.get("channel");
		const parsedChannel = z.enum(shareChannelEnum.enumValues).safeParse(rawChannel);
		if (!parsedChannel.success) {
			setResponseStatus(400);
			throw new Error("Invalid sharing channel.");
		}
		const channel = parsedChannel.data;

		const files = extractFormDataFiles(formData);
		validateImageFiles(files);

		return await uploadOptimizedImagesToR2(
			files,
			() => `${channel}/manual/${crypto.randomUUID()}.webp`,
		);
	});

const cleanupSharingImagesInput = z.object({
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

export const downloadLinkMutationInput = z.object({
	label: nullableTrimmedStringSchema,
	url: httpUrlSchema("Enter a valid download URL"),
});

export const sharedReleaseContentFields = {
	channel: z.enum(shareChannelEnum.enumValues),
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: nullableTrimmedStringSchema,
	event: nullableTrimmedStringSchema,
	catalog: nullableTrimmedStringSchema,
	format: nullableTrimmedStringSchema,
	formatKind: z.enum(shareFormatKindEnum.enumValues),
	genre: nullableTrimmedStringSchema,
	downloadLinks: z.array(downloadLinkMutationInput),
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: nullableTrimmedStringSchema,
};

const sharingMutationFields = {
	...sharedReleaseContentFields,
	authorName: nullableTrimmedStringSchema,
	messageId: nullableTrimmedStringSchema,
};

export const createSharedReleaseInput = z.object(sharingMutationFields);

export const updateSharedReleaseInput = z.object({
	id: positiveIdSchema,
	...sharingMutationFields,
});

const deleteSharedReleaseInput = z.object({
	id: positiveIdSchema,
	channel: z.enum(shareChannelEnum.enumValues),
});

function prepareSharingPayload(data: z.infer<typeof createSharedReleaseInput>) {
	const messageId = normalizeNullableText(data.messageId);
	const images = validateImageKeys(data.channel, data.imageKeys);
	const { downloadLinks, infoLinks } = normalizeSharingLinks(data);
	const meta = normalizeSharedReleaseMetadata(data);
	const authorName = normalizeNullableText(data.authorName);

	return {
		messageId,
		images,
		downloadLinks,
		infoLinks,
		authorName,
		...meta,
	};
}

export const createSharedRelease = createServerFn({ method: "POST" })
	.validator(createSharedReleaseInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const prepared = prepareSharingPayload(data);
		const now = new Date();
		const hasPendingLinks = prepared.downloadLinks.length > 0;
		const searchVector = buildWeightedSearchVector({
			a: data.title,
			b: prepared.artist,
			c: prepared.event,
			d: prepared.extraText,
		});

		try {
			const inserted = await db.transaction(async (tx) => {
				const [row] = await tx
					.insert(sharedRelease)
					.values({
						channel: data.channel,
						source: "web",
						messageId: prepared.messageId,
						createdAt: now,
						authorName: prepared.authorName,
						title: data.title,
						event: prepared.event,
						artist: prepared.artist,
						catalog: prepared.catalog,
						format: prepared.format,
						formatKind: data.formatKind,
						genre: prepared.genre,
						downloadLinks: prepared.downloadLinks,
						infoLinks: prepared.infoLinks,
						images: prepared.images,
						notes: prepared.notes,
						modifiedAt: now,
						searchVector,
					})
					.returning({ id: sharedRelease.id, title: sharedRelease.title });

				await enqueuePendingSync(
					tx,
					[{ entityType: "shared_release", entityId: row.id }],
					now,
				);

				return row;
			});

			dispatchPendingSyncWorkflow({
				source: "sharing:create",
				entityType: "shared_release",
				entityId: inserted.id,
				label: inserted.title,
			});

			return { ...inserted, syncQueued: true, hasPendingLinks };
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
				downloadLinks: sharedRelease.downloadLinks,
				images: sharedRelease.images,
				title: sharedRelease.title,
				artist: sharedRelease.artist,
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

		const prepared = prepareSharingPayload(data);
		const existingLinksByUrl = new Map(existing.downloadLinks.map((link) => [link.url, link]));
		const mergedDownloadLinks = prepared.downloadLinks.map((link) => {
			const prev = existingLinksByUrl.get(link.url);
			if (!prev?.status) return link;
			return {
				...link,
				status: prev.status,
				...(prev.checkedAt ? { checkedAt: prev.checkedAt } : {}),
				...(prev.reason ? { reason: prev.reason } : {}),
			};
		});
		const nextLinkStatus = deriveReleaseLinkStatus(mergedDownloadLinks);

		const hasNewDownloadLink = mergedDownloadLinks.some(
			(link) => !existingLinksByUrl.has(link.url),
		);
		const hasUncheckedLink = mergedDownloadLinks.some(
			(link) => !("status" in link && link.status),
		);
		const hasPendingLinks = hasNewDownloadLink || hasUncheckedLink;

		const searchChanged =
			existing.title !== data.title ||
			(existing.artist ?? null) !== prepared.artist ||
			(existing.event ?? null) !== prepared.event ||
			(existing.catalog ?? null) !== prepared.catalog ||
			(existing.genre ?? null) !== prepared.genre ||
			(existing.notes ?? null) !== prepared.notes;

		const searchVector = searchChanged
			? buildWeightedSearchVector({
					a: data.title,
					b: prepared.artist,
					c: prepared.event,
					d: prepared.extraText,
				})
			: undefined;

		const now = new Date();
		try {
			const updated = await db.transaction(async (tx) => {
				const [row] = await tx
					.update(sharedRelease)
					.set({
						source: "web",
						messageId: existing.messageId || prepared.messageId,
						authorName: prepared.authorName,
						title: data.title,
						event: prepared.event,
						artist: prepared.artist,
						catalog: prepared.catalog,
						format: prepared.format,
						formatKind: data.formatKind,
						genre: prepared.genre,
						downloadLinks: mergedDownloadLinks,
						linkStatus: nextLinkStatus,
						infoLinks: prepared.infoLinks,
						images: prepared.images,
						notes: prepared.notes,
						modifiedAt: now,
						...(searchVector !== undefined ? { searchVector } : {}),
					})
					.where(
						and(eq(sharedRelease.id, data.id), eq(sharedRelease.channel, data.channel)),
					)
					.returning({ id: sharedRelease.id, title: sharedRelease.title });

				if (!row) {
					setResponseStatus(404);
					throw new Error("Release not found.");
				}

				await enqueuePendingSync(
					tx,
					[{ entityType: "shared_release", entityId: row.id }],
					now,
				);

				return row;
			});

			const removedKeys = existing.images.filter((key) => !prepared.images.includes(key));
			if (removedKeys.length > 0) {
				await deleteUnreferencedR2Keys(removedKeys);
			}

			dispatchPendingSyncWorkflow({
				source: "sharing:update",
				entityType: "shared_release",
				entityId: updated.id,
				label: updated.title,
			});

			return { ...updated, syncQueued: true, hasPendingLinks };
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
		const deleted = await db.transaction(async (tx) => {
			const [row] = await tx
				.delete(sharedRelease)
				.where(and(eq(sharedRelease.id, id), eq(sharedRelease.channel, channel)))
				.returning({ id: sharedRelease.id, images: sharedRelease.images });

			if (row) {
				await deletePendingSync(tx, { entityType: "shared_release", entityId: id });
			}
			return row;
		});

		if (!deleted) {
			setResponseStatus(404);
			throw new Error("Release not found.");
		}

		if (deleted.images.length > 0) {
			await deleteUnreferencedR2Keys(deleted.images);
		}

		return { ok: true };
	});
