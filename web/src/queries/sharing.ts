import { takeIf, takeMapped } from "@jabascript/core";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import * as z from "zod/mini";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { db } from "@/db";

const PAGE_SIZE = 50;

export const sharingRouteSearchInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", "lossless", "lossy", "other"])), "all"),
});

export const fetchSharingInput = z.object({
	channel: z.enum(["misc", "ost", "upload"]),
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", "lossless", "lossy", "other"])), "all"),
});

export const fetchSharing = createServerFn({ method: "GET" })
	.validator(fetchSharingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: { channel, search, cursor, cursorPostedAt, cursorRank, searchType, format },
		}) => {
			const sv = takeIf(search, (x) => x !== undefined && x !== "") ?? undefined;
			const svs = takeMapped(sv, (x) => `%${x}%`) ?? undefined;

			type SharingQueryArgs = NonNullable<
				Parameters<typeof db.query.sharedRelease.findMany>["0"]
			>;

			const clause: SharingQueryArgs = {
				orderBy: (t) => sql`${t.postedAt} desc, ${t.id} desc`,
				where: {
					channel,
					...(format !== "all" ? { formatKind: format } : {}),
				},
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
				if (cursor !== undefined && cursorPostedAt !== undefined) {
					const cursorDate = new Date(cursorPostedAt);
					clause.where = {
						...clause.where,
						RAW: (t) => sql`(${t.postedAt}, ${t.id}) < (${cursorDate}, ${cursor})`,
					};
				}

				if (svs !== undefined) {
					if (searchType === "artist") {
						clause.where = { ...clause.where, artist: { ilike: svs } };
					} else if (searchType === "title") {
						clause.where = { ...clause.where, title: { ilike: svs } };
					} else if (searchType === "event") {
						clause.where = { ...clause.where, event: { ilike: svs } };
					}
				}
			}

			const releases = await db.query.sharedRelease.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					channel: true,
					messageId: true,
					discordLink: true,
					postedAt: true,
					authorName: true,
					title: true,
					event: true,
					artist: true,
					album: true,
					catalog: true,
					format: true,
					formatKind: true,
					genre: true,
					downloadLinks: true,
					infoLinks: true,
					notes: true,
				},
				where: clause.where,
				extras: clause.extras,
				orderBy: clause.orderBy,
			});

			return { releases };
		},
	);

export type FetchSharingShape = Awaited<ReturnType<typeof fetchSharing>>;

type SharingPageParam =
	| { cursor?: number; cursorPostedAt?: string; cursorRank?: number }
	| undefined;

export const sharingInfiniteQueryOptions = ({
	channel,
	search,
	searchType,
	format,
}: z.input<typeof fetchSharingInput>) =>
	infiniteQueryOptions({
		queryKey: ["sharedReleases", channel, search, searchType, format],
		initialPageParam: undefined as SharingPageParam,
		queryFn: ({ pageParam }) =>
			fetchSharing({
				data: {
					channel,
					search,
					searchType,
					format,
					cursor: pageParam?.cursor,
					cursorPostedAt: pageParam?.cursorPostedAt,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage): SharingPageParam => {
			if (lastPage.releases.length < PAGE_SIZE) return undefined;
			const last = lastPage.releases.at(-1) as
				| ((typeof lastPage.releases)[number] & { rank?: number })
				| undefined;
			if (!last) return undefined;
			const postedAt =
				last.postedAt instanceof Date ? last.postedAt.toISOString() : String(last.postedAt);
			return { cursor: last.id, cursorPostedAt: postedAt, cursorRank: last.rank };
		},
	});
