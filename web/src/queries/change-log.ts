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
	applySearchAndSort,
	circleReleaseSearchFields,
	cursorInputFields,
	getSortNextPageParam,
	normalizeSearch,
	type QueryTable,
	resolveEffectiveSort,
	type SortPageParam,
	sortOptionSchema,
} from "./search-helpers";
import { idInputSchema, nullableTrimmedStringSchema, positiveIdSchema } from "./validation-helpers";

import { db, dbNoCache } from "@/db";

const PAGE_SIZE = 50;

const changeLogRouteSearchFields = {
	...circleReleaseSearchFields,
	action: z._default(z.optional(z.enum(["all", ...changeLogActionEnum.enumValues])), "all"),
	sort: sortOptionSchema,
};

export const changeLogRouteSearchInput = z.object(changeLogRouteSearchFields);

const fetchChangeLogInput = z.object({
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

			type ChangeLogTable = QueryTable<typeof db.query.changeLog.findMany>;

			const sortResult = applySearchAndSort<ChangeLogTable>({
				effectiveSort,
				isFts,
				sv,
				cursor,
				cursorValue,
				cursorIsNull,
				cursorRank,
				getColumns: (t) => ({
					id: t.id,
					name: t.circleName,
					nameNullable: true,
					createdAt: t.createdAt,
					updatedAt: sql`COALESCE(${t.modifiedAt}, ${t.createdAt})`,
				}),
				extraRawFilters:
					searchType === "release" && svs !== undefined
						? [
								(t) =>
									sql`EXISTS (SELECT 1 FROM unnest(${t.releases}) AS r WHERE r ILIKE ${svs})`,
							]
						: undefined,
			});

			const where = {
				...(action !== "all" ? { action } : {}),
				...(searchType === "circle" && svs !== undefined
					? { circleName: { ilike: svs } }
					: {}),
				...(sortResult.rawWhere ? { RAW: sortResult.rawWhere } : {}),
			};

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
				where: Object.keys(where).length > 0 ? where : undefined,
				with: {
					circle: {
						columns: { id: true, name: true },
					},
				},
				extras: sortResult.extras,
				orderBy: sortResult.orderBy,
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
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(
				lastPage.entries,
				PAGE_SIZE,
				effectiveSort,
				(entry) => entry.circleName,
			),
	});
};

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
	id: positiveIdSchema,
	...changeLogMutationFields,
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
	.validator(idInputSchema)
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
