import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { asc, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { missingDiscography, missingFormatEnum, missingRelease } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { MissingFormat } from "@/types/missing";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	resolveCircleById,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	applySearchAndSort,
	buildHybridFieldMatchSql,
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
import {
	deletePendingSync,
	dispatchPendingSyncWorkflow,
	enqueuePendingSync,
} from "./sync-dispatch";
import {
	idInputSchema,
	nullableTrimmedStringSchema,
	positiveCoercedIdSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db } from "@/db";

const PAGE_SIZE = 100;

const missingRouteSearchFields = {
	...circleReleaseSearchFields,
	format: z._default(z.optional(z.enum(["all", ...missingFormatEnum.enumValues])), "all"),
	messageId: z.optional(z.string().check(z.trim())),
	circleId: positiveCoercedIdSchema,
	sort: sortOptionSchema,
};

export const missingRouteSearchInput = z.object(missingRouteSearchFields);

const fetchMissingInput = z.object({
	...missingRouteSearchFields,
	...cursorInputFields,
});

export const fetchMissing = createServerFn({ method: "GET" })
	.validator(fetchMissingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: {
				search,
				cursor,
				cursorValue,
				cursorRank,
				searchType,
				format,
				messageId,
				circleId,
				sort,
			},
		}) => {
			const { sv, svs } = normalizeSearch(search);
			const msgId = messageId || undefined;

			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);
			const searchWeight: SearchWeight | undefined =
				searchType === "circle" ? "a" : searchType === "release" ? "b" : undefined;

			type MissingTable = QueryTable<typeof db.query.missingDiscography.findMany>;

			let searchFilter: ((t: MissingTable) => ReturnType<typeof sql>) | undefined;
			let releaseRawWhere:
				| ((r: {
						content: typeof missingRelease.content;
						discographyId: typeof missingRelease.discographyId;
				  }) => ReturnType<typeof sql>)
				| undefined;

			if (sv !== undefined && svs !== undefined) {
				if (searchType === "circle") {
					searchFilter = buildHybridFieldMatchSql<MissingTable>(
						sv,
						svs,
						(t) => t.circleName,
						"a",
					);
				} else if (searchType === "release") {
					const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
					const rFormatClause =
						format !== "all" ? sql` AND r.format = ${format}::missing_format` : sql``;
					const r2FormatClause =
						format !== "all" ? sql` AND r2.format = ${format}::missing_format` : sql``;
					searchFilter = (t) =>
						sql`(EXISTS (SELECT 1 FROM ${missingRelease} AS r WHERE r.discography_id = ${t.id}${rFormatClause} AND r.content ILIKE ${svs}) OR (${t.searchVector} @@ ${matchQuery} AND ts_filter(${t.searchVector}, '{b}') @@ ${matchQuery}))`;
					releaseRawWhere = (r) =>
						sql`(${r.content} ILIKE ${svs} OR to_tsvector('simple', ${r.content}) @@ ${matchQuery} OR NOT EXISTS (SELECT 1 FROM ${missingRelease} AS r2 WHERE r2.discography_id = ${r.discographyId}${r2FormatClause} AND (r2.content ILIKE ${svs} OR to_tsvector('simple', r2.content) @@ ${matchQuery})))`;
				}
			}

			const childReleaseWhere: {
				format?: MissingFormat;
				RAW?: typeof releaseRawWhere;
			} = {
				...(format !== "all" ? { format } : {}),
				...(releaseRawWhere ? { RAW: releaseRawWhere } : {}),
			};
			const hasChildReleaseWhere = Object.keys(childReleaseWhere).length > 0;

			const sortResult = applySearchAndSort<MissingTable>({
				effectiveSort,
				searchWeight,
				searchFilter,
				sv,
				cursor,
				cursorValue,
				cursorRank,
				getColumns: (t) => ({
					id: t.id,
					name: t.circleName,
					createdAt: t.createdAt,
					updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
				}),
			});

			const where = {
				...(msgId !== undefined ? { messageId: msgId } : {}),
				...(circleId !== undefined ? { circleId } : {}),
				...(format !== "all" ? { releases: { format } } : {}),
				...(sortResult.rawWhere ? { RAW: sortResult.rawWhere } : {}),
			};

			const discographies = await db.query.missingDiscography.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					circleName: true,
					circleId: true,
					notes: true,
				},
				where: Object.keys(where).length > 0 ? where : undefined,
				with: {
					releases: {
						columns: {
							id: true,
							format: true,
							formatLabel: true,
							content: true,
							position: true,
						},
						orderBy: { position: "asc" },
						...(hasChildReleaseWhere ? { where: childReleaseWhere } : {}),
					},
				},
				extras: sortResult.extras,
				orderBy: sortResult.orderBy,
			});

			return { discographies };
		},
	);

export type FetchMissingShape = Awaited<ReturnType<typeof fetchMissing>>;

export const missingInfiniteQueryOptions = ({
	search,
	searchType,
	format,
	messageId,
	circleId,
	sort,
}: z.input<typeof missingRouteSearchInput>) => {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	return infiniteQueryOptions({
		queryKey: ["missingDiscographies", search, searchType, format, messageId, circleId, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchMissing({
				data: {
					search,
					searchType,
					format,
					messageId,
					circleId,
					sort,
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.discographies,
				PAGE_SIZE,
				effectiveSort,
				(item) => item.circleName,
			),
	});
};

export const fetchMissingForEdit = createServerFn({ method: "GET" })
	.validator(idInputSchema)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const discography = await db.query.missingDiscography.findFirst({
			columns: {
				id: true,
				circleName: true,
				circleId: true,
				messageId: true,
				messageIndex: true,
				notes: true,
			},
			where: { id },
			with: {
				circle: {
					columns: { id: true, name: true },
				},
				releases: {
					columns: {
						id: true,
						format: true,
						formatLabel: true,
						content: true,
						position: true,
					},
					orderBy: { position: "asc" },
				},
			},
		});

		if (!discography) {
			setResponseStatus(404);
			throw new Error("Missing discography not found.");
		}

		return discography;
	});

export type FetchMissingForEditShape = Awaited<ReturnType<typeof fetchMissingForEdit>>;

export const missingForEditQueryOptions = (id: number) =>
	queryOptions({
		queryKey: ["missingForEdit", id],
		queryFn: () => fetchMissingForEdit({ data: { id } }),
		staleTime: 0,
		gcTime: 0,
	});

const missingReleaseMutationInput = z.object({
	format: z.enum(missingFormatEnum.enumValues),
	formatLabel: z.string().check(z.trim(), z.minLength(1, "Format label is required")),
	content: z.string().check(z.trim(), z.minLength(1, "Release content is required")),
});

const missingMutationFields = {
	circleId: positiveIdSchema,
	messageId: nullableTrimmedStringSchema,
	messageIndex: z._default(z.optional(z.number().check(z.int(), z.gte(0))), 0),
	notes: nullableTrimmedStringSchema,
	releases: z.array(missingReleaseMutationInput),
};

export const createMissingInput = z.object(missingMutationFields);

export const updateMissingInput = z.object({
	id: positiveIdSchema,
	...missingMutationFields,
});

export const createMissingDiscography = createServerFn({ method: "POST" })
	.validator(createMissingInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const messageId = normalizeNullableText(data.messageId);
		const notes = normalizeNullableText(data.notes);
		const circle = await resolveCircleById(data.circleId);

		const searchVector = buildWeightedSearchVector({
			a: circle.name,
			b: data.releases.map((r) => r.content),
			c: notes ?? "",
		});

		const now = new Date();

		try {
			const inserted = await db.transaction(async (tx) => {
				const [row] = await tx
					.insert(missingDiscography)
					.values({
						circleName: circle.name,
						circleId: circle.id,
						source: "web",
						messageId,
						messageIndex: data.messageIndex,
						notes,
						createdAt: now,
						modifiedAt: now,
						searchVector,
					})
					.returning({
						id: missingDiscography.id,
						circleName: missingDiscography.circleName,
					});

				if (data.releases.length > 0) {
					await tx.insert(missingRelease).values(
						data.releases.map((rel, index) => ({
							discographyId: row.id,
							format: rel.format,
							formatLabel: rel.formatLabel,
							content: rel.content,
							position: index,
						})),
					);
				}

				await enqueuePendingSync(
					tx,
					[{ entityType: "missing_discography", entityId: row.id }],
					now,
				);

				return row;
			});

			dispatchPendingSyncWorkflow({
				source: "missing:create",
				entityType: "missing_discography",
				entityId: inserted.id,
				label: inserted.circleName,
			});

			return { ...inserted, syncQueued: true };
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A missing discography with this Discord message ID and index already exists.",
			);
		}
	});

export const updateMissingDiscography = createServerFn({ method: "POST" })
	.validator(updateMissingInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const notes = normalizeNullableText(data.notes);

		try {
			const updated = await db.transaction(async (tx) => {
				const [existing] = await tx
					.select({
						id: missingDiscography.id,
						circleName: missingDiscography.circleName,
						notes: missingDiscography.notes,
						messageId: missingDiscography.messageId,
						messageIndex: missingDiscography.messageIndex,
					})
					.from(missingDiscography)
					.where(eq(missingDiscography.id, data.id))
					.limit(1);

				if (!existing) {
					setResponseStatus(404);
					throw new Error("Missing discography not found.");
				}

				const [existingReleases, circle] = await Promise.all([
					tx
						.select({
							format: missingRelease.format,
							formatLabel: missingRelease.formatLabel,
							content: missingRelease.content,
						})
						.from(missingRelease)
						.where(eq(missingRelease.discographyId, data.id))
						.orderBy(asc(missingRelease.position)),
					resolveCircleById(data.circleId, tx),
				]);

				const hasExistingMessageId = Boolean(existing.messageId);
				const messageId = hasExistingMessageId
					? existing.messageId
					: normalizeNullableText(data.messageId);
				const messageIndex = hasExistingMessageId
					? existing.messageIndex
					: data.messageIndex;

				const releasesChanged =
					existingReleases.length !== data.releases.length ||
					existingReleases.some(
						(r, idx) =>
							r.format !== data.releases[idx]?.format ||
							r.formatLabel !== data.releases[idx]?.formatLabel ||
							r.content !== data.releases[idx]?.content,
					);

				const searchChanged =
					existing.circleName !== circle.name ||
					(existing.notes ?? null) !== notes ||
					existingReleases.length !== data.releases.length ||
					existingReleases.some((r, idx) => r.content !== data.releases[idx]?.content);

				const searchVector = searchChanged
					? buildWeightedSearchVector({
							a: circle.name,
							b: data.releases.map((r) => r.content),
							c: notes ?? "",
						})
					: undefined;

				const now = new Date();
				const [row] = await tx
					.update(missingDiscography)
					.set({
						circleName: circle.name,
						circleId: circle.id,
						source: "web",
						messageId,
						messageIndex,
						notes,
						modifiedAt: now,
						...(searchVector !== undefined ? { searchVector } : {}),
					})
					.where(eq(missingDiscography.id, data.id))
					.returning({
						id: missingDiscography.id,
						circleName: missingDiscography.circleName,
					});

				if (releasesChanged) {
					await tx
						.delete(missingRelease)
						.where(eq(missingRelease.discographyId, data.id));

					if (data.releases.length > 0) {
						await tx.insert(missingRelease).values(
							data.releases.map((rel, index) => ({
								discographyId: data.id,
								format: rel.format,
								formatLabel: rel.formatLabel,
								content: rel.content,
								position: index,
							})),
						);
					}
				}

				await enqueuePendingSync(
					tx,
					[{ entityType: "missing_discography", entityId: row.id }],
					now,
				);

				return row;
			});

			dispatchPendingSyncWorkflow({
				source: "missing:update",
				entityType: "missing_discography",
				entityId: updated.id,
				label: updated.circleName,
			});

			return { ...updated, syncQueued: true };
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A missing discography with this Discord message ID and index already exists.",
			);
		}
	});

export const deleteMissingDiscography = createServerFn({ method: "POST" })
	.validator(idInputSchema)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await db.transaction(async (tx) => {
			const rows = await tx
				.delete(missingDiscography)
				.where(eq(missingDiscography.id, id))
				.returning({ id: missingDiscography.id });

			if (rows.length > 0) {
				await deletePendingSync(tx, { entityType: "missing_discography", entityId: id });
			}
			return rows;
		});

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Missing discography not found.");
		}

		return { ok: true };
	});
