import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import * as z from "zod/mini";

import { shareChannelEnum, shareFormatKindEnum } from "db/schema";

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
import { env } from "@/env";

const PAGE_SIZE = 50;

const sharingSearchFields = {
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorPostedAt: z.optional(z.string()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	format: z._default(z.optional(z.enum(["all", ...shareFormatKindEnum.enumValues])), "all"),
};

export const sharingRouteSearchInput = z.object(sharingSearchFields);

export const fetchSharingInput = z.object({
	channel: z.enum(shareChannelEnum.enumValues),
	...sharingSearchFields,
});

export const fetchSharing = createServerFn({ method: "GET" })
	.validator(fetchSharingInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			data: { channel, search, cursor, cursorPostedAt, cursorRank, searchType, format },
		}) => {
			const { sv, svs } = normalizeSearch(search);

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
				const fts = buildFtsConfig(sv, cursor, cursorRank);
				clause.where = { ...clause.where, RAW: fts.rawWhere };
				clause.extras = fts.extras;
				clause.orderBy = fts.orderBy;
			} else {
				if (cursor !== undefined && cursorPostedAt !== undefined) {
					clause.where = {
						...clause.where,
						RAW: (t) => buildPostedAtCursorSql(t, cursor, cursorPostedAt),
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
					images: true,
					notes: true,
				},
				where: clause.where,
				extras: clause.extras,
				orderBy: clause.orderBy,
			});

			const r2PublicUrl = env.R2_PUBLIC_URL?.replace(/\/+$/, "");

			return {
				releases: releases.map((release) => ({
					...release,
					images: r2PublicUrl
						? release.images.map((key) => `${r2PublicUrl}/${key.replace(/^\/+/, "")}`)
						: [],
				})),
			};
		},
	);

export type FetchSharingShape = Awaited<ReturnType<typeof fetchSharing>>;

export const sharingInfiniteQueryOptions = ({
	channel,
	search,
	searchType,
	format,
}: z.input<typeof fetchSharingInput>) =>
	infiniteQueryOptions({
		queryKey: ["sharedReleases", channel, search, searchType, format],
		initialPageParam: undefined as PostedAtRankPageParam,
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
		getNextPageParam: (lastPage) =>
			getPostedAtRankNextPageParam(
				lastPage.releases as Array<(typeof lastPage.releases)[number] & { rank?: number }>,
				PAGE_SIZE,
			),
	});
