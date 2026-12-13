import { takeIf } from "@jabascript/core";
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
import { nullableTrimmedStringSchema, positiveIdSchema } from "./validation-helpers";

import { db, dbNoCache } from "@/db";

const PAGE_SIZE = 100;

const missingRouteSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	format: z._default(z.optional(z.enum(["all", ...missingFormatEnum.enumValues])), "all"),
	messageId: z.optional(z.string().check(z.trim())),
	circleId: z.optional(z.coerce.number().check(z.int(), z.positive())),
	sort: sortOptionSchema,
};

export const missingRouteSearchInput = z.object(missingRouteSearchFields);

export const fetchMissingInput = z.object({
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
			const msgId = takeIf(messageId, (x) => x !== undefined && x !== "") ?? undefined;

			const isFts = searchType === "all" && sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, isFts);

			type MissingQueryArgs = NonNullable<
				Parameters<typeof db.query.missingDiscography.findMany>["0"]
			>;
			type MissingTable = Parameters<
				Extract<NonNullable<MissingQueryArgs["orderBy"]>, (...args: never[]) => unknown>
			>[0];

			const clause: MissingQueryArgs = {
				where: {
					...(msgId !== undefined ? { messageId: msgId } : {}),
					...(circleId !== undefined ? { circleId } : {}),
				},
			};

			const releaseFilter: {
				format?: MissingFormat;
				content?: { ilike: string };
			} = {};

			if (format !== "all") {
				releaseFilter.format = format;
			}

			if (searchType === "release" && svs !== undefined) {
				releaseFilter.content = { ilike: svs };
			}

			const hasReleaseFilter = Object.keys(releaseFilter).length > 0;
			if (hasReleaseFilter) {
				clause.where = { ...clause.where, releases: releaseFilter };
			}

			if (searchType === "circle" && svs !== undefined) {
				clause.where = { ...clause.where, circleName: { ilike: svs } };
			}

			if (effectiveSort === "relevance") {
				const fts = buildFtsConfig(sv!, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				const sortConfig = buildSortConfig<MissingTable>(
					effectiveSort,
					(t) => ({
						id: t.id,
						name: t.circleName,
						createdAt: t.createdAt,
						updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
					}),
					{ cursor, cursorValue },
				);

				const rawFilters: Array<(t: MissingTable) => ReturnType<typeof sql>> = [];
				if (isFts) {
					rawFilters.push(buildFtsMatchSql<MissingTable>(sv!));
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

			const discographies = await db.query.missingDiscography.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					circleName: true,
					circleId: true,
					notes: true,
				},
				where: Object.keys(clause.where ?? {}).length > 0 ? clause.where : undefined,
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
						...(hasReleaseFilter ? { where: releaseFilter } : {}),
					},
				},
				extras: clause.extras,
				orderBy: clause.orderBy,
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
	const isFts = (searchType ?? "all") === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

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
					cursor: pageParam?.cursor,
					cursorValue: pageParam?.cursorValue,
					cursorIsNull: pageParam?.cursorIsNull,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.discographies as Array<
					(typeof lastPage.discographies)[number] & { rank?: number; sortCursor?: string }
				>,
				PAGE_SIZE,
				effectiveSort,
				(item) => item.circleName,
			),
	});
};

const missingIdSchema = positiveIdSchema;

export const fetchMissingForEditInput = z.object({
	id: missingIdSchema,
});

export const fetchMissingForEdit = createServerFn({ method: "GET" })
	.validator(fetchMissingForEditInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const discography = await dbNoCache.query.missingDiscography.findFirst({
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

export const missingReleaseMutationInput = z.object({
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
	id: missingIdSchema,
	...missingMutationFields,
});

export const deleteMissingInput = z.object({
	id: missingIdSchema,
});

export const createMissingDiscography = createServerFn({ method: "POST" })
	.validator(createMissingInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const messageId = resolveManualMessageId(data.messageId);
		const notes = normalizeNullableText(data.notes);
		const circle = await resolveCircleById(data.circleId);

		const searchVector = buildWeightedSearchVector({
			a: circle.name,
			b: data.releases.map((r) => r.content),
			c: notes ?? "",
		});

		const now = new Date();

		try {
			return await dbNoCache.transaction(async (tx) => {
				const [inserted] = await tx
					.insert(missingDiscography)
					.values({
						circleName: circle.name,
						circleId: circle.id,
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
							discographyId: inserted.id,
							format: rel.format,
							formatLabel: rel.formatLabel,
							content: rel.content,
							position: index,
						})),
					);
				}

				return inserted;
			});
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
			return await dbNoCache.transaction(async (tx) => {
				const [existing] = await tx
					.select({
						id: missingDiscography.id,
						circleName: missingDiscography.circleName,
						messageId: missingDiscography.messageId,
						notes: missingDiscography.notes,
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

				const messageId = resolveManualMessageId(data.messageId, existing.messageId);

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

				const [updated] = await tx
					.update(missingDiscography)
					.set({
						circleName: circle.name,
						circleId: circle.id,
						messageId,
						messageIndex: data.messageIndex,
						notes,
						modifiedAt: new Date(),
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

				return updated;
			});
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A missing discography with this Discord message ID and index already exists.",
			);
		}
	});

export const deleteMissingDiscography = createServerFn({ method: "POST" })
	.validator(deleteMissingInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await dbNoCache
			.delete(missingDiscography)
			.where(eq(missingDiscography.id, id))
			.returning({ id: missingDiscography.id });

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Missing discography not found.");
		}

		return { ok: true };
	});
