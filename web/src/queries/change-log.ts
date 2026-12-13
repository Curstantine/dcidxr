import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { changeLog, changeLogActionEnum, collectionCircle } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	parseCreatedAt,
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

const PAGE_SIZE = 50;

const changeLogRouteSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	action: z._default(z.optional(z.enum(["all", ...changeLogActionEnum.enumValues])), "all"),
	sort: sortOptionSchema,
};

export const changeLogRouteSearchInput = z.object(changeLogRouteSearchFields);

export const fetchChangeLogInput = z.object({
	...changeLogRouteSearchFields,
	...cursorInputFields,
});

export const fetchChangeLog = createServerFn({ method: "GET" })
	.validator(fetchChangeLogInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: {
				search,
				cursor,
				cursorValue,
				cursorIsNull,
				cursorRank,
				searchType,
				action,
				sort,
			},
		}) => {
			const { sv, svs } = normalizeSearch(search);
			const isFts = searchType === "all" && sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, isFts);

			type ChangeLogQueryArgs = NonNullable<
				Parameters<typeof db.query.changeLog.findMany>["0"]
			>;
			type ChangeLogTable = Parameters<
				Extract<NonNullable<ChangeLogQueryArgs["orderBy"]>, (...args: never[]) => unknown>
			>[0];

			const clause: ChangeLogQueryArgs = {
				where: action !== "all" ? { action } : {},
			};

			if (searchType === "circle" && svs !== undefined) {
				clause.where = { ...clause.where, circleName: { ilike: svs } };
			}

			if (effectiveSort === "relevance") {
				const fts = buildFtsConfig(sv!, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				const sortConfig = buildSortConfig<ChangeLogTable>(
					effectiveSort,
					(t) => ({
						id: t.id,
						name: t.circleName,
						nameNullable: true,
						createdAt: t.createdAt,
						updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
					}),
					{ cursor, cursorValue, cursorIsNull },
				);

				const rawFilters: Array<(t: ChangeLogTable) => ReturnType<typeof sql>> = [];
				if (searchType === "release" && svs !== undefined) {
					rawFilters.push(
						(t) =>
							sql`EXISTS (SELECT 1 FROM unnest(${t.releases}) AS r WHERE r ILIKE ${svs})`,
					);
				}
				if (isFts) {
					rawFilters.push(buildFtsMatchSql<ChangeLogTable>(sv!));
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

			const entries = await db.query.changeLog.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					messageId: true,
					messageIndex: true,
					collectionMessageId: true,
					createdAt: true,
					action: true,
					circleName: true,
					circleId: true,
					releases: true,
					previousFormat: true,
					notes: true,
				},
				where: Object.keys(clause.where ?? {}).length > 0 ? clause.where : undefined,
				with: {
					circle: {
						columns: { id: true, name: true },
					},
				},
				extras: clause.extras,
				orderBy: clause.orderBy,
			});

			return { entries };
		},
	);

export type FetchChangeLogShape = Awaited<ReturnType<typeof fetchChangeLog>>;

export const changeLogInfiniteQueryOptions = ({
	search,
	searchType,
	action,
	sort,
}: z.input<typeof changeLogRouteSearchInput>) => {
	const isFts = (searchType ?? "all") === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	return infiniteQueryOptions({
		queryKey: ["changeLogEntries", search, searchType, action, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchChangeLog({
				data: {
					search,
					searchType,
					action,
					sort,
					cursor: pageParam?.cursor,
					cursorValue: pageParam?.cursorValue,
					cursorIsNull: pageParam?.cursorIsNull,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.entries as Array<
					(typeof lastPage.entries)[number] & { rank?: number; sortCursor?: string }
				>,
				PAGE_SIZE,
				effectiveSort,
				(entry) => entry.circleName,
			),
	});
};

const changeLogIdSchema = positiveIdSchema;

const changeLogMutationFields = {
	action: z.enum(changeLogActionEnum.enumValues),
	circleId: z.optional(z.nullable(positiveIdSchema)),
	createdAt: z.optional(z.string().check(z.trim())),
	releases: z.array(z.string().check(z.trim())),
	previousFormat: nullableTrimmedStringSchema,
	notes: nullableTrimmedStringSchema,
	messageId: nullableTrimmedStringSchema,
	messageIndex: z._default(z.optional(z.number().check(z.int(), z.gte(0))), 0),
	collectionMessageId: nullableTrimmedStringSchema,
};

export const createChangeLogInput = z.object(changeLogMutationFields);

export const updateChangeLogInput = z.object({
	id: changeLogIdSchema,
	...changeLogMutationFields,
});

export const deleteChangeLogInput = z.object({
	id: changeLogIdSchema,
});

export const createChangeLogEntry = createServerFn({ method: "POST" })
	.validator(createChangeLogInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const createdAt = parseCreatedAt(data.createdAt);
		const circle = data.circleId != null ? await resolveCircleById(data.circleId) : null;
		const circleId = circle?.id ?? null;
		const circleName = circle?.name ?? null;
		const previousFormat = normalizeNullableText(data.previousFormat);
		const notes = normalizeNullableText(data.notes);
		const collectionMessageId = normalizeNullableText(data.collectionMessageId);
		const messageId = resolveManualMessageId(data.messageId);
		const releases = data.releases.filter((r) => r.length > 0);

		const extraText = [previousFormat, notes].filter(Boolean).join(" ");
		const searchVector = buildWeightedSearchVector({
			a: circleName ?? "",
			b: releases,
			c: extraText,
		});

		try {
			const [inserted] = await dbNoCache
				.insert(changeLog)
				.values({
					messageId,
					messageIndex: data.messageIndex,
					collectionMessageId,
					createdAt,
					action: data.action,
					circleName,
					circleId,
					releases,
					previousFormat,
					notes,
					modifiedAt: new Date(),
					searchVector,
				})
				.returning({ id: changeLog.id });

			return inserted;
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A changelog entry with this Discord message ID and index already exists.",
			);
		}
	});

export const updateChangeLogEntry = createServerFn({ method: "POST" })
	.validator(updateChangeLogInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const [[existing], circleRows] = await Promise.all([
			dbNoCache
				.select({
					id: changeLog.id,
					messageId: changeLog.messageId,
					circleName: changeLog.circleName,
					releases: changeLog.releases,
					previousFormat: changeLog.previousFormat,
					notes: changeLog.notes,
				})
				.from(changeLog)
				.where(eq(changeLog.id, data.id))
				.limit(1),
			data.circleId != null
				? dbNoCache
						.select({ id: collectionCircle.id, name: collectionCircle.name })
						.from(collectionCircle)
						.where(eq(collectionCircle.id, data.circleId))
						.limit(1)
				: Promise.resolve([]),
		]);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Changelog entry not found.");
		}

		const circle = data.circleId != null ? (circleRows[0] ?? null) : null;
		if (data.circleId != null && !circle) {
			setResponseStatus(400);
			throw new Error("Selected circle does not exist.");
		}

		const createdAt = parseCreatedAt(data.createdAt);
		const circleId = circle?.id ?? null;
		const circleName = circle?.name ?? null;
		const previousFormat = normalizeNullableText(data.previousFormat);
		const notes = normalizeNullableText(data.notes);
		const collectionMessageId = normalizeNullableText(data.collectionMessageId);
		const messageId = resolveManualMessageId(data.messageId, existing.messageId);
		const releases = data.releases.filter((r) => r.length > 0);

		const searchChanged =
			(existing.circleName ?? null) !== circleName ||
			(existing.previousFormat ?? null) !== previousFormat ||
			(existing.notes ?? null) !== notes ||
			existing.releases.length !== releases.length ||
			existing.releases.some((r, idx) => r !== releases[idx]);

		const extraText = [previousFormat, notes].filter(Boolean).join(" ");
		const searchVector = searchChanged
			? buildWeightedSearchVector({
					a: circleName ?? "",
					b: releases,
					c: extraText,
				})
			: undefined;

		try {
			const [updated] = await dbNoCache
				.update(changeLog)
				.set({
					messageId,
					messageIndex: data.messageIndex,
					collectionMessageId,
					createdAt,
					action: data.action,
					circleName,
					circleId,
					releases,
					previousFormat,
					notes,
					modifiedAt: new Date(),
					...(searchVector !== undefined ? { searchVector } : {}),
				})
				.where(eq(changeLog.id, data.id))
				.returning({ id: changeLog.id });

			return updated;
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A changelog entry with this Discord message ID and index already exists.",
			);
		}
	});

export const deleteChangeLogEntry = createServerFn({ method: "POST" })
	.validator(deleteChangeLogInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await dbNoCache
			.delete(changeLog)
			.where(eq(changeLog.id, id))
			.returning({ id: changeLog.id });

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Changelog entry not found.");
		}

		return { ok: true };
	});
