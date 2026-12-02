import { takeIf, takeMapped } from "@jabascript/core";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import * as z from "zod/mini";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { db } from "@/db";

const PAGE_SIZE = 50;

export const fetchChangeLogInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	action: z._default(
		z.optional(z.enum(["all", "added", "retagged", "removed", "changed", "updated", "other"])),
		"all",
	),
});

export const fetchChangeLog = createServerFn({ method: "GET" })
	.validator(fetchChangeLogInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({ data: { search, cursor, cursorPostedAt, cursorRank, searchType, action } }) => {
			const sv = takeIf(search, (x) => x !== undefined && x !== "") ?? undefined;
			const svs = takeMapped(sv, (x) => `%${x}%`) ?? undefined;

			type ChangeLogQueryArgs = NonNullable<
				Parameters<typeof db.query.changeLogEntry.findMany>["0"]
			>;

			const clause: ChangeLogQueryArgs = {
				orderBy: (t) => sql`${t.postedAt} desc, ${t.id} desc`,
				where: action !== "all" ? { action } : {},
			};

			if (searchType === "all" && sv !== undefined) {
				const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;

				clause.where = {
					...clause.where,
					RAW: (t) => {
						const match = sql`${t.searchVector} @@ ${matchQuery}`;
						const rank = sql`ts_rank(${t.searchVector}, ${matchQuery})`;
						const afterCursor =
							cursor !== undefined && cursorRank !== undefined
								? sql`(${rank}, ${t.id}) < (${cursorRank}, ${cursor})`
								: sql`true`;

						return sql`${match} AND ${afterCursor}`;
					},
				};

				clause.extras = {
					rank: (t) => sql<number>`ts_rank(${t.searchVector}, ${matchQuery})`,
				};

				clause.orderBy = (t) =>
					sql`ts_rank(${t.searchVector}, ${matchQuery}) desc, ${t.id} desc`;
			} else {
				const hasCursor = cursor !== undefined && cursorPostedAt !== undefined;
				const cursorDate = hasCursor ? new Date(cursorPostedAt) : undefined;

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
							if (hasCursor && cursorDate !== undefined) {
								conditions.push(
									sql`(${t.postedAt}, ${t.id}) < (${cursorDate}, ${cursor})`,
								);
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

type ChangeLogPageParam =
	| { cursor?: number; cursorPostedAt?: string; cursorRank?: number }
	| undefined;

export const changeLogInfiniteQueryOptions = ({
	search,
	searchType,
	action,
}: z.input<typeof fetchChangeLogInput>) =>
	infiniteQueryOptions({
		queryKey: ["changeLogEntries", search, searchType, action],
		initialPageParam: undefined as ChangeLogPageParam,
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
		getNextPageParam: (lastPage): ChangeLogPageParam => {
			if (lastPage.entries.length < PAGE_SIZE) return undefined;
			const last = lastPage.entries.at(-1) as
				| ((typeof lastPage.entries)[number] & { rank?: number })
				| undefined;
			if (!last) return undefined;
			const postedAt =
				last.postedAt instanceof Date ? last.postedAt.toISOString() : String(last.postedAt);
			return { cursor: last.id, cursorPostedAt: postedAt, cursorRank: last.rank };
		},
	});
