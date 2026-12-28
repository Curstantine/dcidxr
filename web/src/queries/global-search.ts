import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { canAccessCollections } from "@/auth/roles";

import { collectionCircle, collectionRelease, shareChannelEnum, sharedRelease } from "db/schema";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type {
	GlobalSearchCircleItem,
	GlobalSearchCounts,
	GlobalSearchResult,
	GlobalSearchScope,
	GlobalSearchSharingItem,
} from "@/types/global-search";

import { buildPrefixTsQuerySql, normalizeSearch } from "./search-helpers";

import { db } from "@/db";

const ALL_COLLECTIONS_LIMIT = 8;
const ALL_SHARING_LIMIT = 12;
const SCOPED_LIMIT = 25;
const MAX_MATCHED_RELEASES = 2;

const globalSearchInput = z.object({
	search: z.string().check(z.trim(), z.maxLength(200)),
	scope: z._default(
		z.optional(z.enum(["all", "collections", ...shareChannelEnum.enumValues])),
		"all",
	),
});

export const fetchGlobalSearch = createServerFn({ method: "GET" })
	.validator(globalSearchInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { search, scope } }): Promise<GlobalSearchResult> => {
		const hasCollectionsAccess = canAccessCollections(context.auth.session.user.role);
		const { sv } = normalizeSearch(search);

		const emptyCounts: GlobalSearchCounts = {
			collections: 0,
			upload: 0,
			ost: 0,
			misc: 0,
		};

		if (!sv) {
			return {
				canAccessCollections: hasCollectionsAccess,
				counts: emptyCounts,
				circles: [],
				releases: [],
			};
		}

		const tsQuery = buildPrefixTsQuerySql(sv);
		const shouldQueryCircles =
			hasCollectionsAccess && (scope === "all" || scope === "collections");
		const shouldQuerySharing = scope !== "collections";

		const circleLimit = scope === "collections" ? SCOPED_LIMIT : ALL_COLLECTIONS_LIMIT;
		const sharingLimit = scope === "all" ? ALL_SHARING_LIMIT : SCOPED_LIMIT;

		const sharingCountsPromise = db
			.select({
				channel: sharedRelease.channel,
				count: sql<number>`count(*)::int`,
			})
			.from(sharedRelease)
			.where(sql`${sharedRelease.searchVector} @@ ${tsQuery}`)
			.groupBy(sharedRelease.channel);

		const circleCountPromise = hasCollectionsAccess
			? db
					.select({
						count: sql<number>`count(*)::int`,
					})
					.from(collectionCircle)
					.where(sql`${collectionCircle.searchVector} @@ ${tsQuery}`)
			: Promise.resolve([{ count: 0 }]);

		const circlesPromise = shouldQueryCircles
			? db
					.select({
						id: collectionCircle.id,
						name: collectionCircle.name,
						status: collectionCircle.status,
						statusText: collectionCircle.statusText,
						releaseCount: sql<number>`(SELECT count(*)::int FROM ${collectionRelease} WHERE ${collectionRelease.circleId} = ${collectionCircle.id})`,
					})
					.from(collectionCircle)
					.where(sql`${collectionCircle.searchVector} @@ ${tsQuery}`)
					.orderBy(
						sql`ts_rank(${collectionCircle.searchVector}, ${tsQuery})::float8 DESC`,
						desc(collectionCircle.id),
					)
					.limit(circleLimit)
			: Promise.resolve([]);

		const sharingWhere =
			scope !== "all" && scope !== "collections"
				? and(
						eq(sharedRelease.channel, scope),
						sql`${sharedRelease.searchVector} @@ ${tsQuery}`,
					)
				: sql`${sharedRelease.searchVector} @@ ${tsQuery}`;

		const releasesPromise: Promise<GlobalSearchSharingItem[]> = shouldQuerySharing
			? db
					.select({
						id: sharedRelease.id,
						channel: sharedRelease.channel,
						title: sharedRelease.title,
						artist: sharedRelease.artist,
						event: sharedRelease.event,
						catalog: sharedRelease.catalog,
						format: sharedRelease.format,
						formatKind: sharedRelease.formatKind,
						genre: sharedRelease.genre,
						linkStatus: sharedRelease.linkStatus,
						authorName: sharedRelease.authorName,
						createdAt: sharedRelease.createdAt,
					})
					.from(sharedRelease)
					.where(sharingWhere)
					.orderBy(
						sql`ts_rank(${sharedRelease.searchVector}, ${tsQuery})::float8 DESC`,
						desc(sharedRelease.createdAt),
						desc(sharedRelease.id),
					)
					.limit(sharingLimit)
			: Promise.resolve([]);

		const [sharingCountRows, circleCountRows, circleRows, releases] = await Promise.all([
			sharingCountsPromise,
			circleCountPromise,
			circlesPromise,
			releasesPromise,
		]);

		const counts: GlobalSearchCounts = {
			collections: circleCountRows[0]?.count ?? 0,
			upload: 0,
			ost: 0,
			misc: 0,
		};

		for (const row of sharingCountRows) {
			counts[row.channel] = row.count;
		}

		let circles: GlobalSearchCircleItem[] = [];
		if (circleRows.length > 0) {
			const circleIds = circleRows.map((c) => c.id);
			const matchedReleaseRows = await db
				.select({
					circleId: collectionRelease.circleId,
					name: collectionRelease.name,
				})
				.from(collectionRelease)
				.where(
					and(
						inArray(collectionRelease.circleId, circleIds),
						sql`to_tsvector('simple', ${collectionRelease.name}) @@ ${tsQuery}`,
					),
				)
				.orderBy(collectionRelease.id);

			const matchedByCircle = new Map<number, string[]>();
			for (const rel of matchedReleaseRows) {
				const list = matchedByCircle.get(rel.circleId) ?? [];
				if (list.length < MAX_MATCHED_RELEASES) {
					list.push(rel.name);
					matchedByCircle.set(rel.circleId, list);
				}
			}

			circles = circleRows.map((c) => ({
				...c,
				matchedReleases: matchedByCircle.get(c.id) ?? [],
			}));
		}

		return {
			canAccessCollections: hasCollectionsAccess,
			counts,
			circles,
			releases,
		};
	});

export const globalSearchQueryOptions = (search: string, scope: GlobalSearchScope) =>
	queryOptions({
		queryKey: ["globalSearch", scope, search],
		queryFn: () => fetchGlobalSearch({ data: { search, scope } }),
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});
