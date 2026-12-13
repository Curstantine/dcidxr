import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { changeLog, changeLogActionEnum } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	parsePostedAt,
	resolveCircleById,
	resolveManualMessageId,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	buildFtsConfig,
	buildPostedAtCursorSql,
	getPostedAtRankNextPageParam,
	normalizeSearch,
	type PostedAtRankPageParam,
} from "./search-helpers";
import { nullableTrimmedStringSchema, positiveIdSchema } from "./validation-helpers";

import { db } from "@/db";

const PAGE_SIZE = 50;

export const fetchChangeLogInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	action: z._default(z.optional(z.enum(["all", ...changeLogActionEnum.enumValues])), "all"),
});

export const fetchChangeLog = createServerFn({ method: "GET" })
	.validator(fetchChangeLogInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({ data: { search, cursor, cursorPostedAt, cursorRank, searchType, action } }) => {
			const { sv, svs } = normalizeSearch(search);

			type ChangeLogQueryArgs = NonNullable<
				Parameters<typeof db.query.changeLog.findMany>["0"]
			>;

			const clause: ChangeLogQueryArgs = {
				orderBy: (t) => sql`${t.postedAt} desc, ${t.id} desc`,
				where: action !== "all" ? { action } : {},
			};

			if (searchType === "all" && sv !== undefined) {
				const fts = buildFtsConfig(sv, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				const hasCursor = cursor !== undefined && cursorPostedAt !== undefined;

				if (searchType === "circle" && svs !== undefined) {
					clause.where = { ...clause.where, circleName: { ilike: svs } };
				}

				if ((searchType === "release" && svs !== undefined) || hasCursor) {
					clause.where = {
						...clause.where,
						RAW: (t) => {
							const conditions = [];
							if (searchType === "release" && svs !== undefined) {
								conditions.push(
									sql`EXISTS (SELECT 1 FROM unnest(${t.releases}) AS r WHERE r ILIKE ${svs})`,
								);
							}
							if (hasCursor) {
								conditions.push(buildPostedAtCursorSql(t, cursor, cursorPostedAt));
							}
							return sql.join(conditions, sql` AND `);
						},
					};
				}
			}

			const entries = await db.query.changeLog.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					messageId: true,
					messageIndex: true,
					collectionMessageId: true,
					postedAt: true,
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
}: z.input<typeof fetchChangeLogInput>) =>
	infiniteQueryOptions({
		queryKey: ["changeLogEntries", search, searchType, action],
		initialPageParam: undefined as PostedAtRankPageParam,
		queryFn: ({ pageParam }) =>
			fetchChangeLog({
				data: {
					search,
					searchType,
					action,
					cursor: pageParam?.cursor,
					cursorPostedAt: pageParam?.cursorPostedAt,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getPostedAtRankNextPageParam(
				lastPage.entries as Array<(typeof lastPage.entries)[number] & { rank?: number }>,
				PAGE_SIZE,
			),
	});

const changeLogIdSchema = positiveIdSchema;

const changeLogMutationFields = {
	action: z.enum(changeLogActionEnum.enumValues),
	circleId: z.optional(z.nullable(positiveIdSchema)),
	postedAt: z.optional(z.string().check(z.trim())),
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
		const postedAt = parsePostedAt(data.postedAt);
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
			const [inserted] = await db
				.insert(changeLog)
				.values({
					messageId,
					messageIndex: data.messageIndex,
					collectionMessageId,
					postedAt,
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
		const [existing] = await db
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
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Changelog entry not found.");
		}

		const postedAt = parsePostedAt(data.postedAt);
		const circle = data.circleId != null ? await resolveCircleById(data.circleId) : null;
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
			const [updated] = await db
				.update(changeLog)
				.set({
					messageId,
					messageIndex: data.messageIndex,
					collectionMessageId,
					postedAt,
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
		const deleted = await db
			.delete(changeLog)
			.where(eq(changeLog.id, id))
			.returning({ id: changeLog.id });

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Changelog entry not found.");
		}

		return { ok: true };
	});
