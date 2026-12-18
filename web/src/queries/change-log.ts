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
	type PendingSyncTarget,
	shouldTriggerCircleCrawl,
} from "./sync-dispatch";
import { idInputSchema, nullableTrimmedStringSchema, positiveIdSchema } from "./validation-helpers";

import { db } from "@/db";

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
			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);
			const searchWeight: SearchWeight | undefined =
				searchType === "circle" ? "a" : searchType === "release" ? "b" : undefined;

			type ChangeLogTable = QueryTable<typeof db.query.changeLog.findMany>;

			let searchFilter: ((t: ChangeLogTable) => ReturnType<typeof sql>) | undefined;
			if (sv !== undefined && svs !== undefined) {
				if (searchType === "circle") {
					searchFilter = buildHybridFieldMatchSql<ChangeLogTable>(
						sv,
						svs,
						(t) => t.circleName,
						"a",
					);
				} else if (searchType === "release") {
					const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
					searchFilter = (t) =>
						sql`(EXISTS (SELECT 1 FROM unnest(${t.releases}) AS r WHERE r ILIKE ${svs}) OR (${t.searchVector} @@ ${matchQuery} AND ts_filter(${t.searchVector}, '{b}') @@ ${matchQuery}))`;
				}
			}

			const sortResult = applySearchAndSort<ChangeLogTable>({
				effectiveSort,
				searchWeight,
				searchFilter,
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
			});

			const where = {
				...(action !== "all" ? { action } : {}),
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
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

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
		const now = new Date();
		const circle =
			data.circleId != null
				? ((
						await db
							.select({
								id: collectionCircle.id,
								name: collectionCircle.name,
								megaLinks: collectionCircle.megaLinks,
							})
							.from(collectionCircle)
							.where(eq(collectionCircle.id, data.circleId))
							.limit(1)
					)[0] ?? null)
				: null;

		if (data.circleId != null && !circle) {
			setResponseStatus(400);
			throw new Error("Selected circle does not exist.");
		}

		const circleId = circle?.id ?? null;
		const circleName = circle?.name ?? null;
		const previousFormat = normalizeNullableText(data.previousFormat);
		const notes = normalizeNullableText(data.notes);
		const collectionMessageId = normalizeNullableText(data.collectionMessageId);
		const messageId = normalizeNullableText(data.messageId);
		const releases = data.releases.filter((r) => r.length > 0);
		const shouldQueueCrawl =
			circle !== null && circle.megaLinks.length > 0 && shouldTriggerCircleCrawl(data.action);

		const extraText = [previousFormat, notes].filter(Boolean).join(" ");
		const searchVector = buildWeightedSearchVector({
			a: circleName ?? "",
			b: releases,
			c: extraText,
		});

		let inserted: { id: number };
		try {
			inserted = await db.transaction(async (tx) => {
				const [row] = await tx
					.insert(changeLog)
					.values({
						source: "web",
						messageId,
						messageIndex: data.messageIndex,
						collectionMessageId,
						createdAt: now,
						action: data.action,
						circleName,
						circleId,
						releases,
						previousFormat,
						notes,
						modifiedAt: now,
						searchVector,
					})
					.returning({ id: changeLog.id });

				const targets: PendingSyncTarget[] = [
					{ entityType: "change_log", entityId: row.id },
				];
				if (shouldQueueCrawl && circle) {
					targets.push({ entityType: "collection_circle", entityId: circle.id });
				}
				await enqueuePendingSync(tx, targets, now);

				return row;
			});
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A changelog entry with this Discord message ID and index already exists.",
			);
		}

		dispatchPendingSyncWorkflow({
			source: "changelog:create",
			entityType: "change_log",
			entityId: inserted.id,
			label: circle?.name,
		});

		return { id: inserted.id, syncQueued: true, circleSyncQueued: shouldQueueCrawl };
	});

export const updateChangeLogEntry = createServerFn({ method: "POST" })
	.validator(updateChangeLogInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const [[existing], circleRows] = await Promise.all([
			db
				.select({
					id: changeLog.id,
					messageId: changeLog.messageId,
					messageIndex: changeLog.messageIndex,
					action: changeLog.action,
					circleId: changeLog.circleId,
					circleName: changeLog.circleName,
					releases: changeLog.releases,
					previousFormat: changeLog.previousFormat,
					notes: changeLog.notes,
				})
				.from(changeLog)
				.where(eq(changeLog.id, data.id))
				.limit(1),
			data.circleId != null
				? db
						.select({
							id: collectionCircle.id,
							name: collectionCircle.name,
							megaLinks: collectionCircle.megaLinks,
						})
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

		const circleId = circle?.id ?? null;
		const circleName = circle?.name ?? null;
		const previousFormat = normalizeNullableText(data.previousFormat);
		const notes = normalizeNullableText(data.notes);
		const collectionMessageId = normalizeNullableText(data.collectionMessageId);
		const hasExistingMessageId = Boolean(existing.messageId);
		const messageId = hasExistingMessageId
			? existing.messageId
			: normalizeNullableText(data.messageId);
		const messageIndex = hasExistingMessageId ? existing.messageIndex : data.messageIndex;
		const releases = data.releases.filter((r) => r.length > 0);

		const releasesChanged =
			existing.releases.length !== releases.length ||
			existing.releases.some((r, idx) => r !== releases[idx]);

		const crawlRelevantChange =
			existing.action !== data.action ||
			(existing.circleId ?? null) !== circleId ||
			releasesChanged ||
			(existing.previousFormat ?? null) !== previousFormat;

		const shouldQueueCrawl =
			circle !== null &&
			circle.megaLinks.length > 0 &&
			shouldTriggerCircleCrawl(data.action) &&
			crawlRelevantChange;

		const searchChanged =
			(existing.circleName ?? null) !== circleName ||
			(existing.previousFormat ?? null) !== previousFormat ||
			(existing.notes ?? null) !== notes ||
			releasesChanged;

		const extraText = [previousFormat, notes].filter(Boolean).join(" ");
		const searchVector = searchChanged
			? buildWeightedSearchVector({
					a: circleName ?? "",
					b: releases,
					c: extraText,
				})
			: undefined;

		const now = new Date();
		let updated: { id: number };
		try {
			updated = await db.transaction(async (tx) => {
				const [row] = await tx
					.update(changeLog)
					.set({
						source: "web",
						messageId,
						messageIndex,
						collectionMessageId,
						action: data.action,
						circleName,
						circleId,
						releases,
						previousFormat,
						notes,
						modifiedAt: now,
						...(searchVector !== undefined ? { searchVector } : {}),
					})
					.where(eq(changeLog.id, data.id))
					.returning({ id: changeLog.id });

				const targets: PendingSyncTarget[] = [
					{ entityType: "change_log", entityId: row.id },
				];
				if (shouldQueueCrawl && circle) {
					targets.push({ entityType: "collection_circle", entityId: circle.id });
				}
				await enqueuePendingSync(tx, targets, now);

				return row;
			});
		} catch (error) {
			rethrowDbConstraintError(
				error,
				"A changelog entry with this Discord message ID and index already exists.",
			);
		}

		dispatchPendingSyncWorkflow({
			source: "changelog:update",
			entityType: "change_log",
			entityId: updated.id,
			label: circle?.name,
		});

		return { id: updated.id, syncQueued: true, circleSyncQueued: shouldQueueCrawl };
	});

export const deleteChangeLogEntry = createServerFn({ method: "POST" })
	.validator(idInputSchema)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await db.transaction(async (tx) => {
			const rows = await tx
				.delete(changeLog)
				.where(eq(changeLog.id, id))
				.returning({ id: changeLog.id });

			if (rows.length > 0) {
				await deletePendingSync(tx, { entityType: "change_log", entityId: id });
			}
			return rows;
		});

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Changelog entry not found.");
		}

		return { ok: true };
	});
