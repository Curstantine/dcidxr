import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import * as z from "zod/mini";

import { changeLogActionEnum } from "db/schema";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildFtsConfig,
	buildPostedAtCursorSql,
	getPostedAtRankNextPageParam,
	normalizeSearch,
	type PostedAtRankPageParam,
} from "./search-helpers";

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
				Parameters<typeof db.query.changeLogEntry.findMany>["0"]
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

			const entries = await db.query.changeLogEntry.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					messageId: true,
					messageIndex: true,
					discordLink: true,
					collectionLink: true,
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
