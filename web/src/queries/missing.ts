import { takeIf, takeMapped } from "@jabascript/core";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import * as z from "zod/mini";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { db } from "@/db";

const PAGE_SIZE = 100;

export const fetchMissingInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	format: z._default(z.optional(z.enum(["all", "any", "lossless", "log100", "other"])), "all"),
	messageId: z.optional(z.string().check(z.trim())),
});

export const fetchMissing = createServerFn({ method: "GET" })
	.validator(fetchMissingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ data: { search, cursor, cursorRank, searchType, format, messageId } }) => {
		const sv = takeIf(search, (x) => x !== undefined && x !== "") ?? undefined;
		const svs = takeMapped(sv, (x) => `%${x}%`) ?? undefined;
		const msgId = takeIf(messageId, (x) => x !== undefined && x !== "") ?? undefined;

		type MissingQueryArgs = NonNullable<
			Parameters<typeof db.query.missingDiscography.findMany>["0"]
		>;

		const clause: MissingQueryArgs = {
			orderBy: { id: "asc" },
			where: {
				...(cursor !== undefined ? { id: { gt: cursor } } : {}),
				...(msgId !== undefined ? { messageId: msgId } : {}),
			},
			with: {},
		};

		const releaseFilter: {
			format?: "any" | "lossless" | "log100" | "other";
			content?: { ilike: string };
		} = {};

		if (format !== "all") {
			releaseFilter.format = format;
		}

		if (searchType === "release" && svs !== undefined) {
			releaseFilter.content = { ilike: svs };
		}

		if (Object.keys(releaseFilter).length > 0) {
			clause.where = { ...clause.where, releases: releaseFilter };
			clause.with!.releases = { where: releaseFilter };
		}

		switch (searchType) {
			case "circle":
				if (svs !== undefined) {
					clause.where = { ...clause.where, circleName: { ilike: svs } };
				}
				break;
			case "release":
				break;
			case "all": {
				if (sv !== undefined) {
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
				}
				break;
			}
		}

		const discographies = await db.query.missingDiscography.findMany({
			limit: PAGE_SIZE,
			columns: {
				id: true,
				circleName: true,
				circleId: true,
				messageId: true,
				discordLink: true,
				notes: true,
			},
			where: Object.keys(clause.where ?? {}).length > 0 ? clause.where : undefined,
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
					...(clause.with?.releases ?? ({} as unknown as {})),
				},
			},
			extras: clause.extras,
			orderBy: clause.orderBy,
		});

		return {
			discographies,
		};
	});

export type FetchMissingShape = Awaited<ReturnType<typeof fetchMissing>>;

type MissingPageParam = { cursor?: number; cursorRank?: number } | undefined;

export const missingInfiniteQueryOptions = ({
	search,
	searchType,
	format,
	messageId,
}: z.input<typeof fetchMissingInput>) =>
	infiniteQueryOptions({
		queryKey: ["missingDiscographies", search, searchType, format, messageId],
		initialPageParam: undefined as MissingPageParam,
		queryFn: ({ pageParam }) =>
			fetchMissing({
				data: {
					search,
					searchType,
					format,
					messageId,
					cursor: pageParam?.cursor,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage): MissingPageParam => {
			if (lastPage.discographies.length < PAGE_SIZE) return undefined;
			const last = lastPage.discographies.at(-1) as
				| ((typeof lastPage.discographies)[number] & { rank?: number })
				| undefined;
			if (!last) return undefined;
			return { cursor: last.id, cursorRank: last.rank };
		},
	});
