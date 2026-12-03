import { collectionCircle, collectionRelease, collectionTrack } from "db/schema";
import { eq, inArray } from "drizzle-orm";

import "../utils/prelude.ts";
import {
	buildWeightedSearchVector,
	deleteByIdsInChunks,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
import { bToMB, chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import { buildStatusText, normalizeStatus, normalizeString } from "../utils/strings.ts";
import type { FetchGroup, SyncInputPayload } from "../utils/types.ts";

const SYNC_CONCURRENCY = 5;
const CHUNK_SIZE = 1000;
const CIRCLE_TX_CHUNK_SIZE = 10;

type ExistingCircleRow = {
	id: number;
	name: string;
	megaLinks: string[];
	status: typeof collectionCircle.$inferSelect.status;
	statusText: string;
	messageId: string | null;
	missingMessageId: string | null;
};

function arraysEqual(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

export async function sync(inputArg?: string): Promise<void> {
	const inputPath = resolvePath(inputArg, "dist/collections/releases.json");
	const input = await readJsonFile<SyncInputPayload>(inputPath);

	if (!Array.isArray(input.groups)) {
		throw new Error("Invalid input JSON: expected top-level 'groups' array.");
	}

	const circles = input.groups.map(normalizeCircle);
	if (circles.length === 0) {
		console.warn("No groups found. Nothing to sync.");
		return;
	}

	await withSyncDb(async (db) => {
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
					missingMessageId: collectionCircle.missingMessageId,
				})
				.from(collectionCircle)
				.where(inArray(collectionCircle.name, chunk));

			for (const row of existing) {
				existingByName.set(row.name, row);
			}
		}

		const missing = circles
			.filter((x) => !existingByName.has(x.circle))
			.map(fetchGroupToCircleInsert);

		console.log("Inserting", missing.length, "missing circles...");

		for (const chunk of chunkIter(missing, CHUNK_SIZE)) {
			const inserted = await db.insert(collectionCircle).values(chunk).returning({
				id: collectionCircle.id,
				name: collectionCircle.name,
				megaLinks: collectionCircle.megaLinks,
				status: collectionCircle.status,
				statusText: collectionCircle.statusText,
				messageId: collectionCircle.messageId,
				missingMessageId: collectionCircle.missingMessageId,
			});

			for (const row of inserted) {
				existingByName.set(row.name, row);
			}
		}

		let dCount = 0;
		let iCount = 0;
		let uCount = 0;
		let processedCount = 0;

		const circleChunks = Array.from(chunkIter(circles, CIRCLE_TX_CHUNK_SIZE));

		await mapWithConcurrency(circleChunks, SYNC_CONCURRENCY, 3, async (circleChunk) => {
			await db.transaction(async (tx) => {
				for (const group of circleChunk) {
					const currentCircle = existingByName.get(group.circle);
					if (currentCircle === undefined) {
						throw new Error(`Couldn't find id for ${group.circle}`);
					}

					const id = currentCircle.id;
					const existing = await tx
						.select()
						.from(collectionRelease)
						.where(eq(collectionRelease.circleId, id));

					const existingLinks = new Map(existing.map((x) => [x.megaLink, x]));
					const incoming = new Set(group.releases.map((x) => x.link));

					const toDelete = existing
						.filter((x) => !incoming.has(x.megaLink))
						.map((r) => r.id);
					if (toDelete.length > 0) {
						dCount += toDelete.length;
						await deleteByIdsInChunks(
							tx,
							collectionRelease,
							collectionRelease.id,
							toDelete,
							CHUNK_SIZE,
						);
					}

					const releasesToInsert = [];
					const releasesToUpdate = [];
					const tracksToInsert = [];
					const releaseIdsToClearTracks = [];

					for (const item of group.releases) {
						const current = existingLinks.get(item.link);
						const sizeMb = bToMB(item.sizeBytes);

						if (!current) {
							releasesToInsert.push({ ...item, sizeMb });
						} else if (current.name !== item.name || current.sizeMb !== sizeMb) {
							uCount += 1;
							releasesToUpdate.push({ id: current.id, name: item.name, sizeMb });
							releaseIdsToClearTracks.push(current.id);
							if (item.files.length > 0) {
								iCount += item.files.length;
								tracksToInsert.push(
									...item.files.map((f) => ({
										name: f.name,
										circleId: id,
										releaseId: current.id,
									})),
								);
							}
						}
					}

					for (const updateChunk of chunkIter(releasesToUpdate, CHUNK_SIZE)) {
						await Promise.all(
							updateChunk.map((updateItem) =>
								tx
									.update(collectionRelease)
									.set({ name: updateItem.name, sizeMb: updateItem.sizeMb })
									.where(eq(collectionRelease.id, updateItem.id)),
							),
						);
					}

					if (releaseIdsToClearTracks.length > 0) {
						await deleteByIdsInChunks(
							tx,
							collectionTrack,
							collectionTrack.releaseId,
							releaseIdsToClearTracks,
							CHUNK_SIZE,
						);
					}

					if (releasesToInsert.length > 0) {
						for (const chunk of chunkIter(releasesToInsert, CHUNK_SIZE)) {
							const dbPayload = chunk.map((r) => ({
								circleId: id,
								name: r.name,
								megaLink: r.link,
								sizeMb: r.sizeMb,
							}));

							const inserted = await tx
								.insert(collectionRelease)
								.values(dbPayload)
								.returning({
									id: collectionRelease.id,
									megaLink: collectionRelease.megaLink,
								});

							iCount += inserted.length;
							const idMap = new Map(inserted.map((i) => [i.megaLink, i.id]));

							for (const r of chunk) {
								const rId = idMap.get(r.link);
								if (rId && r.files.length > 0) {
									iCount += r.files.length;
									tracksToInsert.push(
										...r.files.map((f) => ({
											name: f.name,
											circleId: id,
											releaseId: rId,
										})),
									);
								}
							}
						}
					}

					if (tracksToInsert.length > 0) {
						for (const chunk of chunkIter(tracksToInsert, CHUNK_SIZE)) {
							await tx.insert(collectionTrack).values(chunk);
						}
					}

					const releaseNames = group.releases.map((r) => r.name);
					const trackNames = group.releases.flatMap((r) => r.files.map((f) => f.name));
					const searchVector = await buildWeightedSearchVector({
						a: group.circle,
						b: releaseNames,
						c: trackNames,
					});

					const nextMeta = fetchGroupToCircleInsert(group);
					const metaChanged =
						currentCircle.status !== nextMeta.status ||
						currentCircle.statusText !== nextMeta.statusText ||
						currentCircle.messageId !== nextMeta.messageId ||
						currentCircle.missingMessageId !== nextMeta.missingMessageId ||
						!arraysEqual(currentCircle.megaLinks, nextMeta.megaLinks ?? []);

					if (metaChanged) {
						uCount += 1;
					}

					await tx
						.update(collectionCircle)
						.set({
							megaLinks: nextMeta.megaLinks,
							status: nextMeta.status,
							statusText: nextMeta.statusText,
							messageId: nextMeta.messageId,
							missingMessageId: nextMeta.missingMessageId,
							searchVector,
						})
						.where(eq(collectionCircle.id, id));

					processedCount += 1;
					console.log(
						`[${processedCount}/${circles.length}] Synchronized ${group.circle}`,
					);
				}
			});
		});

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
	});
}

const fetchGroupToCircleInsert = (x: FetchGroup): typeof collectionCircle.$inferInsert => {
	const status = normalizeStatus(x.status);
	return {
		name: x.circle,
		megaLinks: x.links,
		status,
		messageId: x.messageId ?? null,
		missingMessageId: x.missingMessageId ?? null,
		statusText: buildStatusText(x, status),
	};
};

const normalizeCircle = (c: FetchGroup): FetchGroup => {
	const circleName = normalizeString(c.circle);
	if (!circleName) throw new Error("Invalid group: expected non-empty 'circle' name.");

	const links = dedupeByKey(
		c.links.map(normalizeString).filter((x) => x !== null),
		(l) => l,
	);
	const releases = dedupeByKey(c.releases, (x) => `${x.name}::${x.link}`);

	return {
		...c,
		circle: circleName,
		links,
		messageId: normalizeString(c.messageId),
		missingMessageId: normalizeString(c.missingMessageId),
		status: normalizeString(c.status),
		statusMeta: normalizeString(c.statusMeta),
		releases,
		errors: Array.isArray(c.errors) ? c.errors : [],
	};
};
