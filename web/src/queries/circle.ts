import { takeIf } from "@jabascript/core";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import * as z from "zod/mini";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildFtsConfig,
	getIdRankNextPageParam,
	type IdRankPageParam,
	normalizeSearch,
} from "./search-helpers";

import { db } from "@/db";

const PAGE_SIZE = 100;

export const fetchCirclesInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	cursor: z.optional(z.number()),
	cursorRank: z.optional(z.number()),
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
	includeTracks: z._default(z.optional(z.boolean()), false),
	messageId: z.optional(z.string().check(z.trim())),
});

export const fetchCircles = createServerFn({ method: "GET" })
	.validator(fetchCirclesInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({ data: { search, cursor, cursorRank, searchType, includeTracks, messageId } }) => {
			const { sv, svs } = normalizeSearch(search);
			const msgId = takeIf(messageId, (x) => x !== undefined && x !== "") ?? undefined;

			type CircleQueryArgs = NonNullable<
				Parameters<typeof db.query.collectionCircle.findMany>["0"]
			>;
			const clause: CircleQueryArgs = {
				orderBy: { id: "asc" },
				where: {
					...(cursor !== undefined ? { id: { gt: cursor } } : {}),
					...(msgId !== undefined ? { messageId: msgId } : {}),
				},
				with: {},
			};

			switch (searchType) {
				case "circle":
					if (svs !== undefined) {
						clause.where = { ...clause.where, name: { ilike: svs } };
					}
					break;
				case "release":
					if (svs !== undefined) {
						clause.where = { ...clause.where, releases: { name: { ilike: svs } } };
						clause.with!.releases = { where: { name: { ilike: svs } } };
					}
					break;
				case "all": {
					if (sv !== undefined) {
						const fts = buildFtsConfig(sv, cursor, cursorRank);
						clause.where = { ...clause.where, RAW: fts.rawWhere };
						clause.extras = fts.extras;
						clause.orderBy = fts.orderBy;
					}
					break;
				}
			}

			const circles = await db.query.collectionCircle.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					name: true,
					status: true,
					statusText: true,
					messageId: true,
					missingMessageId: true,
					megaLinks: true,
				},
				where: Object.keys(clause.where ?? {}).length > 0 ? clause.where : undefined,
				with: {
					releases: {
						columns: { id: true, name: true, sizeMb: true, megaLink: true },
						with: {
							tracks: !includeTracks
								? undefined
								: { columns: { id: true, name: true }, orderBy: { name: "asc" } },
						},
						...(clause.with?.releases ?? ({} as unknown as {})),
					},
				},
				extras: clause.extras,
				orderBy: clause.orderBy,
			});

			return { circles };
		},
	);

export type FetchCirclesShape = Awaited<ReturnType<typeof fetchCircles>>;

export const circlesInfiniteQueryOptions = ({
	search,
	searchType,
	includeTracks,
	messageId,
}: z.input<typeof fetchCirclesInput>) =>
	infiniteQueryOptions({
		queryKey: ["circles", search, searchType, includeTracks, messageId],
		initialPageParam: undefined as IdRankPageParam,
		queryFn: ({ pageParam }) =>
			fetchCircles({
				data: {
					search,
					searchType,
					includeTracks,
					messageId,
					cursor: pageParam?.cursor,
					cursorRank: pageParam?.cursorRank,
				},
			}),
		getNextPageParam: (lastPage) =>
			getIdRankNextPageParam(
				lastPage.circles as Array<(typeof lastPage.circles)[number] & { rank?: number }>,
				PAGE_SIZE,
			),
	});
