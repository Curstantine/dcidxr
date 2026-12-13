import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { asc, eq, inArray, sql } from "drizzle-orm";
import * as z from "zod/mini";

import {
	circleStatusEnum,
	collectionCircle,
	collectionRelease,
	collectionTrack,
	missingDiscography,
} from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildWeightedSearchVector,
	linkUnlinkedCircleReferences,
	normalizeNullableText,
} from "./mutation-helpers";
import {
	buildFtsConfig,
	buildFtsMatchSql,
	buildSortConfig,
	cursorInputFields,
	escapeLikePattern,
	getSortNextPageParam,
	normalizeSearch,
	resolveEffectiveSort,
	type SortPageParam,
	sortOptionSchema,
} from "./search-helpers";
import {
	httpUrlSchema,
	infoLinkMutationInput,
	normalizeInfoLinks,
	nullableTrimmedStringSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db, dbNoCache } from "@/db";

const PAGE_SIZE = 100;

const circlesRouteSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	includeTracks: z._default(z.optional(z.boolean()), false),
	circleId: z.optional(z.coerce.number().check(z.int(), z.positive())),
	sort: sortOptionSchema,
};

export const circlesRouteSearchInput = z.object(circlesRouteSearchFields);

export const fetchCirclesInput = z.object({
	...circlesRouteSearchFields,
	...cursorInputFields,
});

export const fetchCircles = createServerFn({ method: "GET" })
	.validator(fetchCirclesInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: {
				search,
				cursor,
				cursorValue,
				cursorRank,
				searchType,
				includeTracks,
				circleId,
				sort,
			},
		}) => {
			const { sv, svs } = normalizeSearch(search);

			const isFts = searchType === "all" && sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, isFts);
			let releaseWhere: { name: { ilike: string } } | undefined;

			type CircleQueryArgs = NonNullable<
				Parameters<typeof db.query.collectionCircle.findMany>["0"]
			>;
			type CircleTable = Parameters<
				Extract<NonNullable<CircleQueryArgs["orderBy"]>, (...args: never[]) => unknown>
			>[0];
			const clause: CircleQueryArgs = {
				where: circleId !== undefined ? { id: circleId } : {},
			};

			switch (searchType) {
				case "circle":
					if (svs !== undefined) {
						clause.where = { ...clause.where, name: { ilike: svs } };
					}
					break;
				case "release":
					if (svs !== undefined) {
						clause.where = { ...clause.where, releases: { name: { ilike: svs } } };
						releaseWhere = { name: { ilike: svs } };
					}
					break;
				case "all":
					break;
			}

			if (effectiveSort === "relevance") {
				const fts = buildFtsConfig(sv!, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				const sortConfig = buildSortConfig<CircleTable>(
					effectiveSort,
					(t) => ({
						id: t.id,
						name: t.name,
						createdAt: t.createdAt,
						updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
					}),
					{ cursor, cursorValue },
				);

				const rawFilters: Array<(t: CircleTable) => ReturnType<typeof sql>> = [];
				if (isFts) {
					rawFilters.push(buildFtsMatchSql<CircleTable>(sv!));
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
				where: Object.keys(clause.where ?? {}).length > 0 ? clause.where : undefined,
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
					...clause.extras,
					hasMissing: (t) =>
						sql<boolean>`EXISTS (SELECT 1 FROM ${missingDiscography} WHERE ${missingDiscography.circleId} = ${t.id})`,
				},
				orderBy: clause.orderBy,
			});

			return { circles };
		},
	);

export type FetchCirclesShape = Awaited<ReturnType<typeof fetchCircles>>;

export const circlesInfiniteQueryOptions = ({
	search,
	searchType,
	includeTracks,
	circleId,
	sort,
}: z.input<typeof circlesRouteSearchInput>) => {
	const isFts = (searchType ?? "all") === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	return infiniteQueryOptions({
		queryKey: ["circles", search, searchType, includeTracks, circleId, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchCircles({
				data: {
					search,
					searchType,
					includeTracks,
					circleId,
					sort,
					cursor: pageParam?.cursor,
					cursorValue: pageParam?.cursorValue,
					cursorIsNull: pageParam?.cursorIsNull,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.circles as Array<
					(typeof lastPage.circles)[number] & { rank?: number; sortCursor?: string }
				>,
				PAGE_SIZE,
				effectiveSort,
				(circle) => circle.name,
			),
	});
};

export const fetchCircleForEditInput = z.object({
	id: positiveIdSchema,
});

export const fetchCircleForEdit = createServerFn({ method: "GET" })
	.validator(fetchCircleForEditInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const circle = await dbNoCache.query.collectionCircle.findFirst({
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
					columns: { id: true, name: true, sizeMb: true, megaLink: true },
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

export const searchCircleOptionsInput = z.object({
	search: z.optional(z.string().check(z.trim())),
});

export const searchCircleOptions = createServerFn({ method: "GET" })
	.validator(searchCircleOptionsInput)
	.middleware([authMiddleware, loggingMiddleware])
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

		const escaped = escapeLikePattern(sv);
		const ilikePattern = `%${escaped}%`;
		const lowerSv = sv.toLowerCase();
		const tsQuery = sql`websearch_to_tsquery('simple', ${sv})`;

		const circles = await db
			.select({
				id: collectionCircle.id,
				name: collectionCircle.name,
			})
			.from(collectionCircle)
			.where(
				sql`${collectionCircle.name} ILIKE ${ilikePattern} OR (${collectionCircle.searchVector} @@ ${tsQuery} AND ts_filter(${collectionCircle.searchVector}, '{a}') @@ ${tsQuery})`,
			)
			.orderBy(
				sql`CASE
					WHEN lower(${collectionCircle.name}) = ${lowerSv} THEN 0
					WHEN starts_with(lower(${collectionCircle.name}), ${lowerSv}) THEN 1
					WHEN ${collectionCircle.name} ILIKE ${ilikePattern} THEN 2
					ELSE 3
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

export const circleReleaseMutationInput = z.object({
	id: z.optional(positiveIdSchema),
	name: z.string().check(z.trim(), z.minLength(1, "Release name is required")),
	sizeMb: z.number().check(z.int(), z.gte(0)),
	megaLink: httpUrlSchema("Enter a valid release URL"),
	tracks: z.array(z.string().check(z.trim())),
});

const circleMutationFields = {
	name: z.string().check(z.trim(), z.minLength(1, "Circle name is required")),
	status: z.enum(circleStatusEnum.enumValues),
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

export const deleteCircleInput = z.object({
	id: positiveIdSchema,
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
	tx: Parameters<Parameters<typeof dbNoCache.transaction>[0]>[0],
	rows: { circleId: number; releaseId: number; name: string }[],
) {
	for (let i = 0; i < rows.length; i += TRACK_INSERT_CHUNK_SIZE) {
		await tx.insert(collectionTrack).values(rows.slice(i, i + TRACK_INSERT_CHUNK_SIZE));
	}
}

function resolveStatusText(
	status: (typeof circleStatusEnum.enumValues)[number],
	statusText?: string,
): string {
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

		const searchVector = buildWeightedSearchVector({
			a: data.name,
			b: normalizedReleases.map((r) => r.name),
			c: normalizedReleases.flatMap((r) => r.tracks),
		});

		const now = new Date();

		return await dbNoCache.transaction(async (tx) => {
			const [insertedCircle] = await tx
				.insert(collectionCircle)
				.values({
					name: data.name,
					status: data.status,
					statusText,
					megaLinks,
					infoLinks,
					messageId,
					createdAt: now,
					modifiedAt: now,
					searchVector,
				})
				.returning({ id: collectionCircle.id, name: collectionCircle.name });

			if (normalizedReleases.length > 0) {
				const insertedReleases = await tx
					.insert(collectionRelease)
					.values(
						normalizedReleases.map((rel) => ({
							circleId: insertedCircle.id,
							name: rel.name,
							sizeMb: rel.sizeMb,
							megaLink: rel.megaLink,
						})),
					)
					.returning({ id: collectionRelease.id });

				const trackRows = normalizedReleases.flatMap((rel, idx) =>
					rel.tracks.map((trackName) => ({
						circleId: insertedCircle.id,
						releaseId: insertedReleases[idx].id,
						name: trackName,
					})),
				);

				if (trackRows.length > 0) {
					await insertTracksInChunks(tx, trackRows);
				}
			}

			await linkUnlinkedCircleReferences(tx, insertedCircle.id, insertedCircle.name);

			return insertedCircle;
		});
	});

export const updateCircle = createServerFn({ method: "POST" })
	.validator(updateCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const { megaLinks, infoLinks, normalizedReleases, statusText, messageId } =
			prepareCirclePayload(data);

		return await dbNoCache.transaction(async (tx) => {
			const [existing] = await tx
				.select({ id: collectionCircle.id, name: collectionCircle.name })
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
					sizeMb: collectionRelease.sizeMb,
					megaLink: collectionRelease.megaLink,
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

			if (toDeleteIds.length > 0) {
				await tx
					.delete(collectionRelease)
					.where(inArray(collectionRelease.id, toDeleteIds));
			}

			const releasesToUpdate: {
				id: number;
				name: string;
				sizeMb: number;
				megaLink: string;
			}[] = [];
			const releaseIdsToClearTracks: number[] = [];
			const trackRowsToInsert: { circleId: number; releaseId: number; name: string }[] = [];
			const newReleases: typeof normalizedReleases = [];

			for (const rel of normalizedReleases) {
				if (rel.id !== undefined && existingById.has(rel.id)) {
					const prev = existingById.get(rel.id)!;
					if (
						prev.name !== rel.name ||
						prev.sizeMb !== rel.sizeMb ||
						prev.megaLink !== rel.megaLink
					) {
						releasesToUpdate.push({
							id: rel.id,
							name: rel.name,
							sizeMb: rel.sizeMb,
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
						(r) =>
							sql`(${r.id}::int4, ${r.name}::text, ${r.sizeMb}::int4, ${r.megaLink}::text)`,
					),
					sql`, `,
				);
				await tx.execute(sql`
					UPDATE ${collectionRelease} AS r
					SET name = v.name, size_mb = v.size_mb, mega_link = v.mega_link
					FROM (VALUES ${values}) AS v(id, name, size_mb, mega_link)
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
							sizeMb: rel.sizeMb,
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

			const searchVector = searchTextChanged
				? buildWeightedSearchVector({
						a: data.name,
						b: normalizedReleases.map((r) => r.name),
						c: normalizedReleases.flatMap((r) => r.tracks),
					})
				: undefined;

			const [updatedCircle] = await tx
				.update(collectionCircle)
				.set({
					name: data.name,
					status: data.status,
					statusText,
					megaLinks,
					infoLinks,
					messageId,
					modifiedAt: new Date(),
					...(searchVector !== undefined ? { searchVector } : {}),
				})
				.where(eq(collectionCircle.id, data.id))
				.returning({ id: collectionCircle.id, name: collectionCircle.name });

			if (existing.name.trim().toLowerCase() !== updatedCircle.name.trim().toLowerCase()) {
				await linkUnlinkedCircleReferences(tx, updatedCircle.id, updatedCircle.name);
			}

			return updatedCircle;
		});
	});

export const deleteCircle = createServerFn({ method: "POST" })
	.validator(deleteCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await dbNoCache
			.delete(collectionCircle)
			.where(eq(collectionCircle.id, id))
			.returning({ id: collectionCircle.id });

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Circle not found.");
		}

		return { ok: true };
	});
