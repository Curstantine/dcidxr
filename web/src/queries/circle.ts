import { takeIf } from "@jabascript/core";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { eq, inArray } from "drizzle-orm";
import * as z from "zod/mini";

import { collectionCircle, collectionRelease, collectionTrack, circleStatusEnum } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	rethrowDbConstraintError,
} from "./mutation-helpers";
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

const circleIdSchema = z.number().check(z.int(), z.gte(1));

export const fetchCircleForEditInput = z.object({
	id: circleIdSchema,
});

export const fetchCircleForEdit = createServerFn({ method: "GET" })
	.validator(fetchCircleForEditInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const circle = await db.query.collectionCircle.findFirst({
			columns: {
				id: true,
				name: true,
				status: true,
				statusText: true,
				megaLinks: true,
				messageId: true,
				missingMessageId: true,
			},
			where: { id },
			with: {
				releases: {
					columns: { id: true, name: true, sizeMb: true, megaLink: true },
					orderBy: { id: "asc" },
					with: {
						tracks: {
							columns: { id: true, name: true },
							orderBy: { name: "asc" },
						},
					},
				},
			},
		});

		if (!circle) {
			setResponseStatus(404);
			throw new Error("Circle not found.");
		}

		return circle;
	});

export type FetchCircleForEditShape = Awaited<ReturnType<typeof fetchCircleForEdit>>;

export const circleForEditQueryOptions = (id: number) =>
	queryOptions({
		queryKey: ["circleForEdit", id],
		queryFn: () => fetchCircleForEdit({ data: { id } }),
		staleTime: 0,
		gcTime: 0,
	});

export const circleReleaseMutationInput = z.object({
	id: z.optional(circleIdSchema),
	name: z.string().check(z.trim(), z.minLength(1, "Release name is required")),
	sizeMb: z.number().check(z.int(), z.gte(0)),
	megaLink: z.pipe(z.string().check(z.trim()), z.url("Enter a valid release URL")),
	tracks: z.array(z.string().check(z.trim())),
});

const circleMutationFields = {
	name: z.string().check(z.trim(), z.minLength(1, "Circle name is required")),
	status: z.enum(circleStatusEnum.enumValues),
	statusText: z.optional(z.string().check(z.trim())),
	megaLinks: z.array(z.pipe(z.string().check(z.trim()), z.url("Enter a valid MEGA URL"))),
	messageId: z.optional(z.nullable(z.string().check(z.trim()))),
	missingMessageId: z.optional(z.nullable(z.string().check(z.trim()))),
	releases: z.array(circleReleaseMutationInput),
};

export const createCircleInput = z.object(circleMutationFields);

export const updateCircleInput = z.object({
	id: circleIdSchema,
	...circleMutationFields,
});

export const deleteCircleInput = z.object({
	id: circleIdSchema,
});

function resolveStatusText(
	status: (typeof circleStatusEnum.enumValues)[number],
	statusText?: string,
): string {
	const trimmed = statusText?.trim();
	if (trimmed) return trimmed;
	switch (status) {
		case "complete":
			return "Complete";
		case "missing":
			return "Missing";
		case "incomplete":
			return "Missing releases";
	}
}

export const createCircle = createServerFn({ method: "POST" })
	.validator(createCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const megaLinks = Array.from(new Set(data.megaLinks.filter((l) => l.length > 0)));
		const normalizedReleases = data.releases.map((rel) => ({
			...rel,
			tracks: rel.tracks.filter((t) => t.length > 0),
		}));
		const statusText = resolveStatusText(data.status, data.statusText);
		const messageId = normalizeNullableText(data.messageId);
		const missingMessageId = normalizeNullableText(data.missingMessageId);

		const searchVector = buildWeightedSearchVector({
			a: data.name,
			b: normalizedReleases.map((r) => r.name),
			c: normalizedReleases.flatMap((r) => r.tracks),
		});

		try {
			return await db.transaction(async (tx) => {
				const [insertedCircle] = await tx
					.insert(collectionCircle)
					.values({
						name: data.name,
						status: data.status,
						statusText,
						megaLinks,
						messageId,
						missingMessageId,
						searchVector,
					})
					.returning({ id: collectionCircle.id, name: collectionCircle.name });

				for (const rel of normalizedReleases) {
					const [insertedRelease] = await tx
						.insert(collectionRelease)
						.values({
							circleId: insertedCircle.id,
							name: rel.name,
							sizeMb: rel.sizeMb,
							megaLink: rel.megaLink,
						})
						.returning({ id: collectionRelease.id });

					if (rel.tracks.length > 0) {
						await tx.insert(collectionTrack).values(
							rel.tracks.map((trackName) => ({
								circleId: insertedCircle.id,
								releaseId: insertedRelease.id,
								name: trackName,
							})),
						);
					}
				}

				return insertedCircle;
			});
		} catch (error) {
			rethrowDbConstraintError(error, "A circle with these identifiers already exists.");
		}
	});

export const updateCircle = createServerFn({ method: "POST" })
	.validator(updateCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const megaLinks = Array.from(new Set(data.megaLinks.filter((l) => l.length > 0)));
		const normalizedReleases = data.releases.map((rel) => ({
			...rel,
			tracks: rel.tracks.filter((t) => t.length > 0),
		}));
		const statusText = resolveStatusText(data.status, data.statusText);
		const messageId = normalizeNullableText(data.messageId);
		const missingMessageId = normalizeNullableText(data.missingMessageId);

		const searchVector = buildWeightedSearchVector({
			a: data.name,
			b: normalizedReleases.map((r) => r.name),
			c: normalizedReleases.flatMap((r) => r.tracks),
		});

		try {
			return await db.transaction(async (tx) => {
				const [existing] = await tx
					.select({ id: collectionCircle.id })
					.from(collectionCircle)
					.where(eq(collectionCircle.id, data.id))
					.limit(1);

				if (!existing) {
					setResponseStatus(404);
					throw new Error("Circle not found.");
				}

				const existingReleases = await tx
					.select({ id: collectionRelease.id })
					.from(collectionRelease)
					.where(eq(collectionRelease.circleId, data.id));

				const existingIds = new Set(existingReleases.map((r) => r.id));
				const incomingIds = new Set(
					normalizedReleases
						.map((r) => r.id)
						.filter((id): id is number => id !== undefined && existingIds.has(id)),
				);

				const toDeleteIds = existingReleases
					.map((r) => r.id)
					.filter((id) => !incomingIds.has(id));

				if (toDeleteIds.length > 0) {
					await tx
						.delete(collectionRelease)
						.where(inArray(collectionRelease.id, toDeleteIds));
				}

				for (const rel of normalizedReleases) {
					if (rel.id !== undefined && existingIds.has(rel.id)) {
						await tx
							.update(collectionRelease)
							.set({
								name: rel.name,
								sizeMb: rel.sizeMb,
								megaLink: rel.megaLink,
							})
							.where(eq(collectionRelease.id, rel.id));

						await tx
							.delete(collectionTrack)
							.where(eq(collectionTrack.releaseId, rel.id));

						if (rel.tracks.length > 0) {
							await tx.insert(collectionTrack).values(
								rel.tracks.map((trackName) => ({
									circleId: data.id,
									releaseId: rel.id!,
									name: trackName,
								})),
							);
						}
					} else {
						const [insertedRelease] = await tx
							.insert(collectionRelease)
							.values({
								circleId: data.id,
								name: rel.name,
								sizeMb: rel.sizeMb,
								megaLink: rel.megaLink,
							})
							.returning({ id: collectionRelease.id });

						if (rel.tracks.length > 0) {
							await tx.insert(collectionTrack).values(
								rel.tracks.map((trackName) => ({
									circleId: data.id,
									releaseId: insertedRelease.id,
									name: trackName,
								})),
							);
						}
					}
				}

				const [updatedCircle] = await tx
					.update(collectionCircle)
					.set({
						name: data.name,
						status: data.status,
						statusText,
						megaLinks,
						messageId,
						missingMessageId,
						searchVector,
					})
					.where(eq(collectionCircle.id, data.id))
					.returning({ id: collectionCircle.id, name: collectionCircle.name });

				return updatedCircle;
			});
		} catch (error) {
			rethrowDbConstraintError(error, "A circle with these identifiers already exists.");
		}
	});

export const deleteCircle = createServerFn({ method: "POST" })
	.validator(deleteCircleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { id } }) => {
		const deleted = await db
			.delete(collectionCircle)
			.where(eq(collectionCircle.id, id))
			.returning({ id: collectionCircle.id });

		if (deleted.length === 0) {
			setResponseStatus(404);
			throw new Error("Circle not found.");
		}

		return { ok: true };
	});
