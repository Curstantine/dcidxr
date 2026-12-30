import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import * as z from "zod/mini";

import {
	collectionCircle,
	collectionRelease,
	collectionTrack,
	missingDiscography,
	userFavoriteCircle,
} from "db/schema";

import { adminAuthMiddleware, collectionsAuthMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { CIRCLE_STATUSES, type CircleStatus } from "@/types/circle";

import { linkUnlinkedCircleReferences, normalizeNullableText } from "./mutation-helpers";
import {
	applySearchAndSort,
	buildPrefixTsQuerySql,
	circleReleaseSearchFields,
	cursorInputFields,
	getSortNextPageParam,
	normalizeSearch,
	type QueryTable,
	resolveEffectiveSort,
	type SearchWeight,
	type SortPageParam,
	sortOptionSchema,
} from "./search-helpers";
import { deleteUnreferencedR2Keys, resolveR2ImageUrls } from "./sharing-images";
import {
	deletePendingSync,
	dispatchPendingSyncWorkflow,
	enqueuePendingSync,
} from "./sync-dispatch";
import {
	httpUrlSchema,
	idInputSchema,
	infoLinkMutationInput,
	normalizeInfoLinks,
	nullableTrimmedStringSchema,
	positiveCoercedIdSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db, type DbTx } from "@/db";
import {
	createCircleReleaseNotifications,
	filterTrulyNewReleaseNames,
	triggerPendingPushDispatch,
} from "@/notifications/dispatch";

const PAGE_SIZE = 100;
const RELEASES_PAGE_SIZE = 50;

const circlesRouteSearchFields = {
	...circleReleaseSearchFields,
	includeTracks: z._default(z.optional(z.boolean()), false),
	favoritesOnly: z._default(z.optional(z.boolean()), false),
	circleId: positiveCoercedIdSchema,
	sort: sortOptionSchema,
};

export const circlesRouteSearchInput = z.object(circlesRouteSearchFields);

const fetchCirclesInput = z.object({
	...circlesRouteSearchFields,
	...cursorInputFields,
});

export const fetchCircles = createServerFn({ method: "GET" })
	.validator(fetchCirclesInput)
	.middleware([collectionsAuthMiddleware, loggingMiddleware])
	.handler(
		async ({
			context,
			data: {
				search,
				cursor,
				cursorValue,
				cursorRank,
				searchType,
				includeTracks,
				favoritesOnly,
				circleId,
				sort,
			},
		}) => {
			const userId = context.auth.session.user.id;
			const { sv } = normalizeSearch(search);

			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);
			const searchWeight: SearchWeight | undefined =
				searchType === "circle" ? "a" : searchType === "release" ? "b" : undefined;

			type CircleTable = QueryTable<typeof db.query.collectionCircle.findMany>;

			let releaseWhere:
				| {
						RAW: (
							r: typeof collectionRelease.$inferSelect extends never
								? never
								: {
										name: typeof collectionRelease.name;
										circleId: typeof collectionRelease.circleId;
									},
						) => ReturnType<typeof sql>;
				  }
				| undefined;

			if (sv !== undefined && searchType === "release") {
				const matchQuery = buildPrefixTsQuerySql(sv);
				releaseWhere = {
					RAW: (r) =>
						sql`(to_tsvector('simple', ${r.name}) @@ ${matchQuery} OR NOT EXISTS (SELECT 1 FROM ${collectionRelease} AS r2 WHERE r2.circle_id = ${r.circleId} AND to_tsvector('simple', r2.name) @@ ${matchQuery}))`,
				};
			}

			const sortResult = applySearchAndSort<CircleTable>({
				effectiveSort,
				searchWeight,
				sv,
				cursor,
				cursorValue,
				cursorRank,
				getColumns: (t) => ({
					id: t.id,
					name: t.name,
					createdAt: t.createdAt,
					updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
				}),
			});

			const combinedRawWhere =
				favoritesOnly || sortResult.rawWhere
					? (t: CircleTable) => {
							const favClause = favoritesOnly
								? sql`EXISTS (SELECT 1 FROM ${userFavoriteCircle} WHERE ${userFavoriteCircle.userId} = ${userId} AND ${userFavoriteCircle.circleId} = ${t.id})`
								: undefined;
							const sortClause = sortResult.rawWhere?.(t);
							if (favClause && sortClause) {
								return sql`(${favClause} AND ${sortClause})`;
							}
							return (favClause ?? sortClause)!;
						}
					: undefined;

			const where = {
				...(circleId !== undefined ? { id: circleId } : {}),
				...(combinedRawWhere ? { RAW: combinedRawWhere } : {}),
			};

			const circles = await db.query.collectionCircle.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					name: true,
					status: true,
					statusText: true,
					megaLinks: true,
					infoLinks: true,
				},
				where: Object.keys(where).length > 0 ? where : undefined,
				with: {
					releases: {
						columns: { id: true, name: true, megaLink: true },
						...(releaseWhere ? { where: releaseWhere } : {}),
						with: {
							tracks: !includeTracks
								? undefined
								: { columns: { id: true, name: true }, orderBy: { name: "asc" } },
						},
					},
				},
				extras: {
					...sortResult.extras,
					hasMissing: (t) =>
						sql<boolean>`EXISTS (SELECT 1 FROM ${missingDiscography} WHERE ${missingDiscography.circleId} = ${t.id})`,
					isFavorited: (t) =>
						sql<boolean>`EXISTS (SELECT 1 FROM ${userFavoriteCircle} WHERE ${userFavoriteCircle.userId} = ${userId} AND ${userFavoriteCircle.circleId} = ${t.id})`,
				},
				orderBy: sortResult.orderBy,
			});

			return { circles };
		},
	);

export type FetchCirclesShape = Awaited<ReturnType<typeof fetchCircles>>;

export const circlesInfiniteQueryOptions = ({
	search,
	searchType,
	includeTracks,
	favoritesOnly,
	circleId,
	sort,
}: z.input<typeof circlesRouteSearchInput>) => {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	return infiniteQueryOptions({
		queryKey: ["circles", search, searchType, includeTracks, favoritesOnly, circleId, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchCircles({
				data: {
					search,
					searchType,
					includeTracks,
					favoritesOnly,
					circleId,
					sort,
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.circles,
				PAGE_SIZE,
				effectiveSort,
				(circle) => circle.name,
			),
	});
};

export const fetchCollectionReleases = createServerFn({ method: "GET" })
	.validator(fetchCirclesInput)
	.middleware([collectionsAuthMiddleware, loggingMiddleware])
	.handler(
		async ({
			context,
			data: {
				search,
				cursor,
				cursorValue,
				cursorRank,
				searchType,
				includeTracks,
				favoritesOnly,
				circleId,
				sort,
			},
		}) => {
			const userId = context.auth.session.user.id;
			const { sv } = normalizeSearch(search);

			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);
			const searchWeight: SearchWeight | undefined =
				searchType === "circle" ? "a" : searchType === "release" ? "b" : undefined;

			type JoinedReleaseTable = {
				id: typeof collectionRelease.id;
				searchVector: typeof collectionCircle.searchVector;
			};

			const extraRawFilters: Array<(t: JoinedReleaseTable) => SQL> = [];

			if (circleId !== undefined) {
				extraRawFilters.push(() => eq(collectionCircle.id, circleId));
			}

			if (favoritesOnly) {
				extraRawFilters.push(
					() =>
						sql`EXISTS (SELECT 1 FROM ${userFavoriteCircle} WHERE ${userFavoriteCircle.userId} = ${userId} AND ${userFavoriteCircle.circleId} = ${collectionCircle.id})`,
				);
			}

			if (sv !== undefined && searchType === "release") {
				const matchQuery = buildPrefixTsQuerySql(sv);
				extraRawFilters.push(
					() =>
						sql`(to_tsvector('simple', ${collectionRelease.name}) @@ ${matchQuery} OR NOT EXISTS (SELECT 1 FROM ${collectionRelease} AS r2 WHERE r2.circle_id = ${collectionRelease.circleId} AND to_tsvector('simple', r2.name) @@ ${matchQuery}))`,
				);
			}

			const joinedTable: JoinedReleaseTable = {
				id: collectionRelease.id,
				searchVector: collectionCircle.searchVector,
			};

			const sortResult = applySearchAndSort<JoinedReleaseTable>({
				effectiveSort,
				searchWeight,
				sv,
				cursor,
				cursorValue,
				cursorRank,
				extraRawFilters,
				getColumns: (t) => ({
					id: t.id,
					name: collectionRelease.name,
					createdAt: collectionCircle.createdAt,
					updatedAt: sql`COALESCE(${collectionCircle.modifiedAt}, ${collectionCircle.createdAt})`,
				}),
			});

			const rows = await db
				.select({
					id: collectionRelease.id,
					name: collectionRelease.name,
					megaLink: collectionRelease.megaLink,
					images: collectionRelease.images,
					circleId: collectionCircle.id,
					circleName: collectionCircle.name,
					circleStatus: collectionCircle.status,
					circleStatusText: collectionCircle.statusText,
					circleInfoLinks: collectionCircle.infoLinks,
					hasMissing: sql<boolean>`EXISTS (SELECT 1 FROM ${missingDiscography} WHERE ${missingDiscography.circleId} = ${collectionCircle.id})`,
					isFavorited: sql<boolean>`EXISTS (SELECT 1 FROM ${userFavoriteCircle} WHERE ${userFavoriteCircle.userId} = ${userId} AND ${userFavoriteCircle.circleId} = ${collectionCircle.id})`,
					...(sortResult.extras && "rank" in sortResult.extras
						? { rank: sortResult.extras.rank(joinedTable) }
						: {}),
					...(sortResult.extras && "sortCursor" in sortResult.extras
						? { sortCursor: sortResult.extras.sortCursor(joinedTable) }
						: {}),
				})
				.from(collectionRelease)
				.innerJoin(collectionCircle, eq(collectionRelease.circleId, collectionCircle.id))
				.where(sortResult.rawWhere?.(joinedTable))
				.orderBy(sortResult.orderBy(joinedTable))
				.limit(RELEASES_PAGE_SIZE);

			let tracksByRelease: Map<number, { id: number; name: string }[]> | undefined;
			if (includeTracks && rows.length > 0) {
				const releaseIds = rows.map((r) => r.id);
				const tracks = await db
					.select({
						id: collectionTrack.id,
						releaseId: collectionTrack.releaseId,
						name: collectionTrack.name,
					})
					.from(collectionTrack)
					.where(inArray(collectionTrack.releaseId, releaseIds))
					.orderBy(asc(collectionTrack.name));

				tracksByRelease = new Map();
				for (const track of tracks) {
					const list = tracksByRelease.get(track.releaseId) ?? [];
					list.push({ id: track.id, name: track.name });
					tracksByRelease.set(track.releaseId, list);
				}
			}

			return {
				releases: rows.map((row) => ({
					...row,
					images: resolveR2ImageUrls(row.images),
					tracks: includeTracks ? (tracksByRelease?.get(row.id) ?? []) : undefined,
				})),
			};
		},
	);

export type FetchCollectionReleasesShape = Awaited<ReturnType<typeof fetchCollectionReleases>>;

export const collectionReleasesInfiniteQueryOptions = ({
	search,
	searchType,
	includeTracks,
	favoritesOnly,
	circleId,
	sort,
}: z.input<typeof circlesRouteSearchInput>) => {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	return infiniteQueryOptions({
		queryKey: [
			"collectionReleases",
			search,
			searchType,
			includeTracks,
			favoritesOnly,
			circleId,
			sort,
		],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchCollectionReleases({
				data: {
					search,
					searchType,
					includeTracks,
					favoritesOnly,
					circleId,
					sort,
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.releases,
				RELEASES_PAGE_SIZE,
				effectiveSort,
				(release) => release.name,
			),
	});
};

export const fetchCircleForEdit = createServerFn({ method: "GET" })
	.validator(idInputSchema)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const circle = await db.query.collectionCircle.findFirst({
			columns: {
				id: true,
				name: true,
				status: true,
				statusText: true,
				megaLinks: true,
				infoLinks: true,
				messageId: true,
			},
			where: { id },
			with: {
				releases: {
					columns: { id: true, name: true, megaLink: true },
					orderBy: { id: "asc" },
					with: {
						tracks: {
							columns: { id: true, name: true },
							orderBy: { name: "asc" },
						},
					},
				},
			},
		});

		if (!circle) {
			setResponseStatus(404);
			throw new Error("Circle not found.");
		}

		return circle;
	});

export type FetchCircleForEditShape = Awaited<ReturnType<typeof fetchCircleForEdit>>;

export const circleForEditQueryOptions = (id: number) =>
	queryOptions({
		queryKey: ["circleForEdit", id],
		queryFn: () => fetchCircleForEdit({ data: { id } }),
		staleTime: 0,
		gcTime: 0,
	});

export type CircleOption = {
	id: number;
	name: string;
};

const searchCircleOptionsInput = z.object({
	search: z.optional(z.string().check(z.trim())),
});

export const searchCircleOptions = createServerFn({ method: "GET" })
	.validator(searchCircleOptionsInput)
	.middleware([collectionsAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { search } }) => {
		const sv = search?.trim() ?? "";

		if (!sv) {
			const circles = await db
				.select({
					id: collectionCircle.id,
					name: collectionCircle.name,
				})
				.from(collectionCircle)
				.orderBy(sql`lower(${collectionCircle.name}) asc`, asc(collectionCircle.id))
				.limit(25);

			return { circles };
		}

		const lowerSv = sv.toLowerCase();
		const tsQuery = buildPrefixTsQuerySql(sv);

		const circles = await db
			.select({
				id: collectionCircle.id,
				name: collectionCircle.name,
			})
			.from(collectionCircle)
			.where(
				sql`(${collectionCircle.searchVector} @@ ${tsQuery} AND ts_filter(${collectionCircle.searchVector}, '{a}') @@ ${tsQuery})`,
			)
			.orderBy(
				sql`CASE
					WHEN lower(${collectionCircle.name}) = ${lowerSv} THEN 0
					WHEN starts_with(lower(${collectionCircle.name}), ${lowerSv}) THEN 1
					ELSE 2
				END asc`,
				sql`lower(${collectionCircle.name}) asc`,
				asc(collectionCircle.id),
			)
			.limit(25);

		return { circles };
	});

export const circleOptionsQueryOptions = (search: string) =>
	queryOptions({
		queryKey: ["circleOptions", search],
		queryFn: () => searchCircleOptions({ data: { search } }),
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});

const circleReleaseMutationInput = z.object({
	id: z.optional(positiveIdSchema),
	name: z.string().check(z.trim(), z.minLength(1, "Release name is required")),
	megaLink: httpUrlSchema("Enter a valid release URL"),
	tracks: z.array(z.string().check(z.trim())),
});

const circleMutationFields = {
	name: z.string().check(z.trim(), z.minLength(1, "Circle name is required")),
	status: z.enum(CIRCLE_STATUSES),
	statusText: z.optional(z.string().check(z.trim())),
	megaLinks: z.array(httpUrlSchema("Enter a valid MEGA URL")),
	infoLinks: z.array(infoLinkMutationInput),
	messageId: nullableTrimmedStringSchema,
	releases: z.array(circleReleaseMutationInput),
};

export const createCircleInput = z.object(circleMutationFields);

export const updateCircleInput = z.object({
	id: positiveIdSchema,
	...circleMutationFields,
});

const TRACK_INSERT_CHUNK_SIZE = 500;

function prepareCirclePayload(data: z.infer<typeof createCircleInput>) {
	const megaLinks = Array.from(new Set(data.megaLinks.filter((l) => l.length > 0)));
	const infoLinks = normalizeInfoLinks(data.infoLinks);
	const normalizedReleases = data.releases.map((rel) => ({
		...rel,
		tracks: rel.tracks.filter((t) => t.length > 0),
	}));
	const statusText = resolveStatusText(data.status, data.statusText);
	const messageId = normalizeNullableText(data.messageId);

	return { megaLinks, infoLinks, normalizedReleases, statusText, messageId };
}

function sameSortedStrings(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const sa = [...a].sort();
	const sb = [...b].sort();
	return sa.every((v, i) => v === sb[i]);
}

async function insertTracksInChunks(
	tx: DbTx,
	rows: { circleId: number; releaseId: number; name: string }[],
) {
	for (let i = 0; i < rows.length; i += TRACK_INSERT_CHUNK_SIZE) {
		await tx.insert(collectionTrack).values(rows.slice(i, i + TRACK_INSERT_CHUNK_SIZE));
	}
}

function resolveStatusText(status: CircleStatus, statusText?: string): string {
	const trimmed = statusText?.trim();
	if (trimmed) return trimmed;
	switch (status) {
		case "complete":
			return "Complete";
		case "missing":
			return "Missing";
		case "incomplete":
			return "Missing releases";
	}
}

export const createCircle = createServerFn({ method: "POST" })
	.validator(createCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const { megaLinks, infoLinks, normalizedReleases, statusText, messageId } =
			prepareCirclePayload(data);

		const now = new Date();

		const insertedCircle = await db.transaction(async (tx) => {
			const [row] = await tx
				.insert(collectionCircle)
				.values({
					name: data.name,
					status: data.status,
					statusText,
					megaLinks,
					infoLinks,
					source: "web",
					messageId,
					createdAt: now,
					modifiedAt: now,
				})
				.returning({ id: collectionCircle.id, name: collectionCircle.name });

			if (normalizedReleases.length > 0) {
				const insertedReleases = await tx
					.insert(collectionRelease)
					.values(
						normalizedReleases.map((rel) => ({
							circleId: row.id,
							name: rel.name,
							megaLink: rel.megaLink,
						})),
					)
					.returning({ id: collectionRelease.id });

				const trackRows = normalizedReleases.flatMap((rel, idx) =>
					rel.tracks.map((trackName) => ({
						circleId: row.id,
						releaseId: insertedReleases[idx].id,
						name: trackName,
					})),
				);

				if (trackRows.length > 0) {
					await insertTracksInChunks(tx, trackRows);
				}
			}

			await linkUnlinkedCircleReferences(tx, row.id, row.name);
			await enqueuePendingSync(
				tx,
				[{ entityType: "collection_circle", entityId: row.id }],
				now,
			);

			return row;
		});

		dispatchPendingSyncWorkflow({
			source: "circle:create",
			entityType: "collection_circle",
			entityId: insertedCircle.id,
			label: insertedCircle.name,
		});

		return { ...insertedCircle, syncQueued: true, hasMegaLinks: megaLinks.length > 0 };
	});

export const updateCircle = createServerFn({ method: "POST" })
	.validator(updateCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const { megaLinks, infoLinks, normalizedReleases, statusText, messageId } =
			prepareCirclePayload(data);

		const updatedCircle = await db.transaction(async (tx) => {
			const [existing] = await tx
				.select({
					id: collectionCircle.id,
					name: collectionCircle.name,
					messageId: collectionCircle.messageId,
				})
				.from(collectionCircle)
				.where(eq(collectionCircle.id, data.id))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Circle not found.");
			}

			const existingReleases = await tx
				.select({
					id: collectionRelease.id,
					name: collectionRelease.name,
					megaLink: collectionRelease.megaLink,
					images: collectionRelease.images,
				})
				.from(collectionRelease)
				.where(eq(collectionRelease.circleId, data.id));

			const existingTracks =
				existingReleases.length > 0
					? await tx
							.select({
								releaseId: collectionTrack.releaseId,
								name: collectionTrack.name,
							})
							.from(collectionTrack)
							.where(eq(collectionTrack.circleId, data.id))
					: [];

			const existingTracksByRelease = new Map<number, string[]>();
			for (const t of existingTracks) {
				const list = existingTracksByRelease.get(t.releaseId) ?? [];
				list.push(t.name);
				existingTracksByRelease.set(t.releaseId, list);
			}

			const existingById = new Map(existingReleases.map((r) => [r.id, r]));
			const incomingIds = new Set(
				normalizedReleases
					.map((r) => r.id)
					.filter((id): id is number => id !== undefined && existingById.has(id)),
			);

			const toDeleteIds = existingReleases
				.map((r) => r.id)
				.filter((id) => !incomingIds.has(id));
			const removedImageKeys = existingReleases
				.filter((r) => !incomingIds.has(r.id))
				.flatMap((r) => r.images);

			if (toDeleteIds.length > 0) {
				await tx
					.delete(collectionRelease)
					.where(inArray(collectionRelease.id, toDeleteIds));
			}

			const releasesToUpdate: {
				id: number;
				name: string;
				megaLink: string;
			}[] = [];
			const releaseIdsToClearTracks: number[] = [];
			const trackRowsToInsert: { circleId: number; releaseId: number; name: string }[] = [];
			const newReleases: typeof normalizedReleases = [];

			for (const rel of normalizedReleases) {
				if (rel.id !== undefined && existingById.has(rel.id)) {
					const prev = existingById.get(rel.id)!;
					if (prev.name !== rel.name || prev.megaLink !== rel.megaLink) {
						releasesToUpdate.push({
							id: rel.id,
							name: rel.name,
							megaLink: rel.megaLink,
						});
					}

					const prevTracks = existingTracksByRelease.get(rel.id) ?? [];
					if (!sameSortedStrings(prevTracks, rel.tracks)) {
						releaseIdsToClearTracks.push(rel.id);
						for (const trackName of rel.tracks) {
							trackRowsToInsert.push({
								circleId: data.id,
								releaseId: rel.id,
								name: trackName,
							});
						}
					}
				} else {
					newReleases.push(rel);
				}
			}

			if (releasesToUpdate.length > 0) {
				const values = sql.join(
					releasesToUpdate.map(
						(r) => sql`(${r.id}::int4, ${r.name}::text, ${r.megaLink}::text)`,
					),
					sql`, `,
				);
				await tx.execute(sql`
					UPDATE ${collectionRelease} AS r
					SET name = v.name, mega_link = v.mega_link
					FROM (VALUES ${values}) AS v(id, name, mega_link)
					WHERE r.id = v.id
				`);
			}

			if (releaseIdsToClearTracks.length > 0) {
				await tx
					.delete(collectionTrack)
					.where(inArray(collectionTrack.releaseId, releaseIdsToClearTracks));
			}

			if (newReleases.length > 0) {
				const insertedNew = await tx
					.insert(collectionRelease)
					.values(
						newReleases.map((rel) => ({
							circleId: data.id,
							name: rel.name,
							megaLink: rel.megaLink,
						})),
					)
					.returning({ id: collectionRelease.id });

				for (let i = 0; i < newReleases.length; i++) {
					const releaseId = insertedNew[i].id;
					for (const trackName of newReleases[i].tracks) {
						trackRowsToInsert.push({
							circleId: data.id,
							releaseId,
							name: trackName,
						});
					}
				}
			}

			if (trackRowsToInsert.length > 0) {
				await insertTracksInChunks(tx, trackRowsToInsert);
			}

			const searchTextChanged =
				existing.name !== data.name ||
				!sameSortedStrings(
					existingReleases.map((r) => r.name),
					normalizedReleases.map((r) => r.name),
				) ||
				!sameSortedStrings(
					existingTracks.map((t) => t.name),
					normalizedReleases.flatMap((r) => r.tracks),
				);

			const now = new Date();
			const [row] = await tx
				.update(collectionCircle)
				.set({
					name: data.name,
					status: data.status,
					statusText,
					megaLinks,
					infoLinks,
					source: "web",
					messageId: existing.messageId || messageId,
					modifiedAt: now,
					...(searchTextChanged ? { searchVector: sql`''::tsvector` } : {}),
				})
				.where(eq(collectionCircle.id, data.id))
				.returning({ id: collectionCircle.id, name: collectionCircle.name });

			if (existing.name.trim().toLowerCase() !== row.name.trim().toLowerCase()) {
				await linkUnlinkedCircleReferences(tx, row.id, row.name);
			}

			await enqueuePendingSync(
				tx,
				[{ entityType: "collection_circle", entityId: row.id }],
				now,
			);

			const deletedReleaseNames = existingReleases
				.filter((r) => !incomingIds.has(r.id))
				.map((r) => r.name);
			const addedReleaseNames = filterTrulyNewReleaseNames(
				newReleases.map((r) => r.name),
				deletedReleaseNames,
			);
			const notifiedCount =
				addedReleaseNames.length > 0
					? await createCircleReleaseNotifications(tx, {
							circleId: row.id,
							circleName: row.name,
							addedReleaseNames,
						})
					: 0;

			return { ...row, notifiedCount, removedImageKeys };
		});

		if (updatedCircle.removedImageKeys.length > 0) {
			await deleteUnreferencedR2Keys(updatedCircle.removedImageKeys);
		}

		dispatchPendingSyncWorkflow({
			source: "circle:update",
			entityType: "collection_circle",
			entityId: updatedCircle.id,
			label: updatedCircle.name,
		});

		if (updatedCircle.notifiedCount > 0) {
			triggerPendingPushDispatch();
		}

		return {
			id: updatedCircle.id,
			name: updatedCircle.name,
			syncQueued: true,
			hasMegaLinks: megaLinks.length > 0,
		};
	});

export const deleteCircle = createServerFn({ method: "POST" })
	.validator(idInputSchema)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await db.transaction(async (tx) => {
			const releaseImages = await tx
				.select({ images: collectionRelease.images })
				.from(collectionRelease)
				.where(eq(collectionRelease.circleId, id));

			const rows = await tx
				.delete(collectionCircle)
				.where(eq(collectionCircle.id, id))
				.returning({ id: collectionCircle.id });

			if (rows.length > 0) {
				await deletePendingSync(tx, { entityType: "collection_circle", entityId: id });
			}
			return { rows, removedImageKeys: releaseImages.flatMap((r) => r.images) };
		});

		if (deleted.rows.length === 0) {
			setResponseStatus(404);
			throw new Error("Circle not found.");
		}

		if (deleted.removedImageKeys.length > 0) {
			await deleteUnreferencedR2Keys(deleted.removedImageKeys);
		}

		return { ok: true };
	});
