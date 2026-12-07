import { collectionCircle, collectionRelease, collectionTrack } from "db/schema";
import { eq, inArray } from "drizzle-orm";

import {
	buildWeightedSearchVector,
	type CrawlerDb,
	deleteByIdsInChunks,
	updateServerMeta,
	withDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
import { bToMB, chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import { buildStatusText, normalizeStatus, normalizeString } from "../utils/strings.ts";
import type { CrawledGroup, DbCircleStatus, PushInputPayload, Release } from "../utils/types.ts";

const SYNC_CONCURRENCY = 5;
const CHUNK_SIZE = 1000;
const CIRCLE_TX_CHUNK_SIZE = 10;

type ExistingCircleRow = {
	id: number;
	name: string;
	megaLinks: string[];
	status: DbCircleStatus;
	statusText: string;
	messageId: string | null;
};

type ExistingReleaseRow = typeof collectionRelease.$inferSelect;

function arraysEqual(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameSortedStrings(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const sa = [...a].sort();
	const sb = [...b].sort();
	return sa.every((v, i) => v === sb[i]);
}

export async function pushCollections(inputArg?: string, existingDb?: CrawlerDb): Promise<void> {
	const inputPath = resolvePath(inputArg, "dist/collections/releases.json");
	const input = await readJsonFile<PushInputPayload>(inputPath);

	if (!Array.isArray(input.groups)) {
		throw new Error("Invalid input JSON: expected top-level 'groups' array.");
	}

	const circles = input.groups.map(normalizeCircle);
	if (circles.length === 0) {
		console.warn("No groups found. Nothing to push.");
		return;
	}

	await withDb(async (db) => {
		const existingByName = new Map<string, ExistingCircleRow>();

		const names = circles.map((x) => x.circle);
		for (const chunk of chunkIter(names, CHUNK_SIZE)) {
			console.log("Collecting data for", chunk.length, "circles");
			const existing = await db
				.select({
					id: collectionCircle.id,
					name: collectionCircle.name,
					megaLinks: collectionCircle.megaLinks,
					status: collectionCircle.status,
					statusText: collectionCircle.statusText,
					messageId: collectionCircle.messageId,
				})
				.from(collectionCircle)
				.where(inArray(collectionCircle.name, chunk));

			for (const row of existing) {
				existingByName.set(row.name, row);
			}
		}

		const missing = circles
			.filter((x) => !existingByName.has(x.circle))
			.map(crawledGroupToCircleInsert);

		console.log("Inserting", missing.length, "missing circles...");

		for (const chunk of chunkIter(missing, CHUNK_SIZE)) {
			const inserted = await db.insert(collectionCircle).values(chunk).returning({
				id: collectionCircle.id,
				name: collectionCircle.name,
				megaLinks: collectionCircle.megaLinks,
				status: collectionCircle.status,
				statusText: collectionCircle.statusText,
				messageId: collectionCircle.messageId,
			});

			for (const row of inserted) {
				existingByName.set(row.name, row);
			}
		}

		let processedCount = 0;
		const circleChunks = Array.from(chunkIter(circles, CIRCLE_TX_CHUNK_SIZE));

		const chunkStats = await mapWithConcurrency(
			circleChunks,
			SYNC_CONCURRENCY,
			3,
			async (circleChunk) => {
				const chunkCircleIds = circleChunk.map((group) => {
					const row = existingByName.get(group.circle);
					if (!row) throw new Error(`Couldn't find id for ${group.circle}`);
					return row.id;
				});

				const chunkReleases = await db
					.select()
					.from(collectionRelease)
					.where(inArray(collectionRelease.circleId, chunkCircleIds));

				const releasesByCircle = new Map<number, ExistingReleaseRow[]>();
				const existingReleaseIds: number[] = [];
				for (const rel of chunkReleases) {
					const list = releasesByCircle.get(rel.circleId) ?? [];
					list.push(rel);
					releasesByCircle.set(rel.circleId, list);
					existingReleaseIds.push(rel.id);
				}

				const tracksByRelease = new Map<number, string[]>();
				for (const idChunk of chunkIter(existingReleaseIds, CHUNK_SIZE)) {
					const rows = await db
						.select({
							releaseId: collectionTrack.releaseId,
							name: collectionTrack.name,
						})
						.from(collectionTrack)
						.where(inArray(collectionTrack.releaseId, idChunk));

					for (const t of rows) {
						const list = tracksByRelease.get(t.releaseId) ?? [];
						list.push(t.name);
						tracksByRelease.set(t.releaseId, list);
					}
				}

				type PreparedCirclePlan = {
					circleId: number;
					circleName: string;
					toDeleteIds: number[];
					releasesToInsert: Array<Release & { sizeMb: number }>;
					releasesToUpdate: Array<{ id: number; name: string; sizeMb: number }>;
					releaseIdsToClearTracks: number[];
					tracksForUpdatedReleases: Array<{
						name: string;
						circleId: number;
						releaseId: number;
					}>;
					nextMeta: typeof collectionCircle.$inferInsert;
					metaChanged: boolean;
					searchVector: Awaited<ReturnType<typeof buildWeightedSearchVector>>;
				};

				const plans: PreparedCirclePlan[] = [];

				for (const group of circleChunk) {
					const currentCircle = existingByName.get(group.circle)!;
					const id = currentCircle.id;
					const existing = releasesByCircle.get(id) ?? [];

					const existingLinks = new Map(existing.map((x) => [x.megaLink, x]));
					const incoming = new Set(group.releases.map((x) => x.link));

					const toDeleteIds = existing
						.filter((x) => !incoming.has(x.megaLink))
						.map((r) => r.id);

					const releasesToInsert: Array<Release & { sizeMb: number }> = [];
					const releasesToUpdate: Array<{ id: number; name: string; sizeMb: number }> =
						[];
					const releaseIdsToClearTracks: number[] = [];
					const tracksForUpdatedReleases: Array<{
						name: string;
						circleId: number;
						releaseId: number;
					}> = [];

					for (const item of group.releases) {
						const current = existingLinks.get(item.link);
						const sizeMb = bToMB(item.sizeBytes);

						if (!current) {
							releasesToInsert.push({ ...item, sizeMb });
							continue;
						}

						const releaseMetaChanged =
							current.name !== item.name || current.sizeMb !== sizeMb;
						const prevTracks = tracksByRelease.get(current.id) ?? [];
						const nextTrackNames = item.files.map((f) => f.name);
						const tracksChanged = !sameSortedStrings(prevTracks, nextTrackNames);

						if (releaseMetaChanged) {
							releasesToUpdate.push({ id: current.id, name: item.name, sizeMb });
						}

						if (releaseMetaChanged || tracksChanged) {
							releaseIdsToClearTracks.push(current.id);
							for (const f of item.files) {
								tracksForUpdatedReleases.push({
									name: f.name,
									circleId: id,
									releaseId: current.id,
								});
							}
						}
					}

					const nextMeta = crawledGroupToCircleInsert(group);
					const metaChanged =
						currentCircle.status !== nextMeta.status ||
						currentCircle.statusText !== nextMeta.statusText ||
						currentCircle.messageId !== nextMeta.messageId ||
						!arraysEqual(currentCircle.megaLinks, nextMeta.megaLinks ?? []);

					const hasReleaseChanges =
						toDeleteIds.length > 0 ||
						releasesToInsert.length > 0 ||
						releasesToUpdate.length > 0 ||
						releaseIdsToClearTracks.length > 0;

					if (!metaChanged && !hasReleaseChanges) {
						processedCount += 1;
						continue;
					}

					const releaseNames = group.releases.map((r) => r.name);
					const trackNames = group.releases.flatMap((r) => r.files.map((f) => f.name));
					const searchVector = await buildWeightedSearchVector({
						a: group.circle,
						b: releaseNames,
						c: trackNames,
					});

					plans.push({
						circleId: id,
						circleName: group.circle,
						toDeleteIds,
						releasesToInsert,
						releasesToUpdate,
						releaseIdsToClearTracks,
						tracksForUpdatedReleases,
						nextMeta,
						metaChanged,
						searchVector,
					});
				}

				if (plans.length === 0) {
					return { inserted: 0, updated: 0, deleted: 0 };
				}

				const result = await db.transaction(async (tx) => {
					let inserted = 0;
					let updated = 0;
					let deleted = 0;

					for (const plan of plans) {
						if (plan.toDeleteIds.length > 0) {
							deleted += plan.toDeleteIds.length;
							await deleteByIdsInChunks(
								tx,
								collectionRelease,
								collectionRelease.id,
								plan.toDeleteIds,
								CHUNK_SIZE,
							);
						}

						for (const updateItem of plan.releasesToUpdate) {
							updated += 1;
							await tx
								.update(collectionRelease)
								.set({ name: updateItem.name, sizeMb: updateItem.sizeMb })
								.where(eq(collectionRelease.id, updateItem.id));
						}

						if (plan.releaseIdsToClearTracks.length > 0) {
							await deleteByIdsInChunks(
								tx,
								collectionTrack,
								collectionTrack.releaseId,
								plan.releaseIdsToClearTracks,
								CHUNK_SIZE,
							);
						}

						const tracksToInsert = [...plan.tracksForUpdatedReleases];
						inserted += plan.tracksForUpdatedReleases.length;

						if (plan.releasesToInsert.length > 0) {
							for (const chunk of chunkIter(plan.releasesToInsert, CHUNK_SIZE)) {
								const insertedReleases = await tx
									.insert(collectionRelease)
									.values(
										chunk.map((r) => ({
											circleId: plan.circleId,
											name: r.name,
											megaLink: r.link,
											sizeMb: r.sizeMb,
										})),
									)
									.returning({
										id: collectionRelease.id,
										megaLink: collectionRelease.megaLink,
									});

								inserted += insertedReleases.length;
								const idMap = new Map(
									insertedReleases.map((i) => [i.megaLink, i.id]),
								);

								for (const r of chunk) {
									const rId = idMap.get(r.link);
									if (rId && r.files.length > 0) {
										inserted += r.files.length;
										for (const f of r.files) {
											tracksToInsert.push({
												name: f.name,
												circleId: plan.circleId,
												releaseId: rId,
											});
										}
									}
								}
							}
						}

						for (const chunk of chunkIter(tracksToInsert, CHUNK_SIZE)) {
							await tx.insert(collectionTrack).values(chunk);
						}

						if (plan.metaChanged) {
							updated += 1;
						}

						await tx
							.update(collectionCircle)
							.set({
								megaLinks: plan.nextMeta.megaLinks,
								status: plan.nextMeta.status,
								statusText: plan.nextMeta.statusText,
								messageId: plan.nextMeta.messageId,
								searchVector: plan.searchVector,
							})
							.where(eq(collectionCircle.id, plan.circleId));

						processedCount += 1;
						console.log(
							`[${processedCount}/${circles.length}] Synchronized ${plan.circleName}`,
						);
					}

					return { inserted, updated, deleted };
				});

				return result;
			},
		);

		const iCount = chunkStats.reduce((sum, s) => sum + s.inserted, 0);
		const uCount = chunkStats.reduce((sum, s) => sum + s.updated, 0);
		const dCount = chunkStats.reduce((sum, s) => sum + s.deleted, 0);

		await updateServerMeta(db, "last_indexed");

		const circleCount = circles.length;
		const { errCount, releaseCount } = circles.reduce(
			(t, r) => {
				t.releaseCount += r.releases.length;
				t.errCount += r.errors.length;
				return t;
			},
			{ errCount: 0, releaseCount: 0 },
		);

		console.log(
			`Synchronized ${circleCount} circles, ${releaseCount} releases, and found ${errCount} errors.\n`,
			`  - insertions: ${iCount}\n`,
			`  - updates: ${uCount}\n`,
			`  - deletions: ${dCount}`,
		);
	}, existingDb);
}

const crawledGroupToCircleInsert = (x: CrawledGroup): typeof collectionCircle.$inferInsert => {
	const status = normalizeStatus(x.status);
	return {
		name: x.circle,
		megaLinks: x.links,
		status,
		messageId: x.messageId ?? null,
		statusText: buildStatusText(x, status),
	};
};

const normalizeCircle = (c: CrawledGroup): CrawledGroup => {
	const circleName = normalizeString(c.circle);
	if (!circleName) throw new Error("Invalid group: expected non-empty 'circle' name.");

	const links = dedupeByKey(
		c.links.map(normalizeString).filter((x) => x !== null),
		(l) => l,
	);
	const releases = dedupeByKey(c.releases, (x) => x.link);

	return {
		...c,
		circle: circleName,
		links,
		messageId: normalizeString(c.messageId),
		status: normalizeString(c.status),
		statusMeta: normalizeString(c.statusMeta),
		releases,
		errors: Array.isArray(c.errors) ? c.errors : [],
	};
};
