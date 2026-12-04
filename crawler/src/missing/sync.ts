import { missingDiscography, missingRelease } from "db/schema";
import { eq, inArray } from "drizzle-orm";

import {
	buildWeightedSearchVector,
	deleteStaleNonManualRows,
	entryKey,
	loadCircleIdLookup,
	type SyncDb,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, readOptionalJsonFile, resolvePath } from "../utils/files.ts";
import { chunkIter, mapWithConcurrency } from "../utils/index.ts";
import type {
	MissingDiscographyEntry,
	MissingTransformOutputPayload,
	TransformOutputPayload,
} from "../utils/types.ts";

const SYNC_CONCURRENCY = 5;
const CHUNK_SIZE = 1000;
const TX_CHUNK_SIZE = 25;

function buildReleasesSignature(
	releases: Array<{ format: string; formatLabel: string; content: string; position: number }>,
): string {
	return releases
		.map((r) => `${r.position}\0${r.format}\0${r.formatLabel}\0${r.content}`)
		.join("\n");
}

export async function syncMissing(
	inputArg?: string,
	collectionsArg?: string,
	existingDb?: SyncDb,
): Promise<void> {
	const inputPath = resolvePath(inputArg, "dist/missing/transformed.json");
	const collectionsPath = resolvePath(collectionsArg, "dist/collections/transformed.json");
	const input = await readJsonFile<MissingTransformOutputPayload>(inputPath);

	if (!Array.isArray(input.discographies)) {
		throw new Error("Invalid input JSON: expected top-level 'discographies' array.");
	}

	const entries = input.discographies;
	if (entries.length === 0) {
		console.warn("No missing discographies found. Nothing to sync.");
		return;
	}

	const collections = await readOptionalJsonFile<TransformOutputPayload>(collectionsPath);

	await withSyncDb(async (db) => {
		const lookupCircleId = await loadCircleIdLookup(db);

		const circleIdByMessageId = new Map<string, number>();
		if (collections && Array.isArray(collections.groups)) {
			for (const group of collections.groups) {
				if (!group.missingMessageId) continue;
				const circleId = lookupCircleId(group.circle);
				if (circleId !== null) {
					circleIdByMessageId.set(group.missingMessageId, circleId);
				}
			}
		}

		const countPerMessageId = new Map<string, number>();
		for (const entry of entries) {
			countPerMessageId.set(
				entry.messageId,
				(countPerMessageId.get(entry.messageId) ?? 0) + 1,
			);
		}

		const resolveCircleId = (entry: MissingDiscographyEntry): number | null => {
			const byName = lookupCircleId(entry.circleName);
			if (byName !== null) return byName;

			if ((countPerMessageId.get(entry.messageId) ?? 0) === 1) {
				for (const msgId of entry.messageIds) {
					const byMsg = circleIdByMessageId.get(msgId);
					if (byMsg !== undefined) return byMsg;
				}
			}

			return null;
		};

		const existingRows = await db
			.select({
				id: missingDiscography.id,
				messageId: missingDiscography.messageId,
				messageIndex: missingDiscography.messageIndex,
				circleName: missingDiscography.circleName,
				circleId: missingDiscography.circleId,
				notes: missingDiscography.notes,
			})
			.from(missingDiscography);

		const existingByKey = new Map(
			existingRows.map((row) => [entryKey(row.messageId, row.messageIndex), row]),
		);

		const incomingKeys = new Set(
			entries.map((entry) => entryKey(entry.messageId, entry.messageIndex)),
		);

		const dCount = await deleteStaleNonManualRows(
			db,
			missingDiscography,
			missingDiscography.id,
			existingRows,
			(row) => incomingKeys.has(entryKey(row.messageId, row.messageIndex)),
			CHUNK_SIZE,
		);

		let processedCount = 0;
		const entryChunks = Array.from(chunkIter(entries, TX_CHUNK_SIZE));

		const chunkStats = await mapWithConcurrency(
			entryChunks,
			SYNC_CONCURRENCY,
			3,
			async (entryChunk) => {
				const existingIds = entryChunk
					.map(
						(entry) =>
							existingByKey.get(entryKey(entry.messageId, entry.messageIndex))?.id,
					)
					.filter((id): id is number => id !== undefined);

				const existingReleasesByDiscography = new Map<
					number,
					Array<{
						format: string;
						formatLabel: string;
						content: string;
						position: number;
					}>
				>();

				if (existingIds.length > 0) {
					const rows = await db
						.select({
							discographyId: missingRelease.discographyId,
							format: missingRelease.format,
							formatLabel: missingRelease.formatLabel,
							content: missingRelease.content,
							position: missingRelease.position,
						})
						.from(missingRelease)
						.where(inArray(missingRelease.discographyId, existingIds))
						.orderBy(missingRelease.position);

					for (const r of rows) {
						const list = existingReleasesByDiscography.get(r.discographyId) ?? [];
						list.push(r);
						existingReleasesByDiscography.set(r.discographyId, list);
					}
				}

				type PreparedEntry = {
					entry: MissingDiscographyEntry;
					resolvedCircleId: number | null;
					existingId?: number;
					releasesChanged: boolean;
					searchVector: Awaited<ReturnType<typeof buildWeightedSearchVector>>;
				};

				const plans: PreparedEntry[] = [];

				for (const entry of entryChunk) {
					const resolvedCircleId = resolveCircleId(entry);
					const existing = existingByKey.get(
						entryKey(entry.messageId, entry.messageIndex),
					);

					if (!existing) {
						const searchVector = await buildWeightedSearchVector({
							a: entry.circleName,
							b: entry.releases.map((r) => r.content),
							c: entry.notes ?? "",
						});
						plans.push({
							entry,
							resolvedCircleId,
							releasesChanged: entry.releases.length > 0,
							searchVector,
						});
						continue;
					}

					const existingReleases = existingReleasesByDiscography.get(existing.id) ?? [];
					const releasesChanged =
						buildReleasesSignature(entry.releases) !==
						buildReleasesSignature(existingReleases);
					const metaChanged =
						existing.circleName !== entry.circleName ||
						existing.circleId !== resolvedCircleId ||
						existing.notes !== entry.notes;

					if (!releasesChanged && !metaChanged) {
						continue;
					}

					const searchVector = await buildWeightedSearchVector({
						a: entry.circleName,
						b: entry.releases.map((r) => r.content),
						c: entry.notes ?? "",
					});

					plans.push({
						entry,
						resolvedCircleId,
						existingId: existing.id,
						releasesChanged,
						searchVector,
					});
				}

				if (plans.length === 0) {
					processedCount += entryChunk.length;
					console.log(
						`[${processedCount}/${entries.length}] Synchronized missing discographies`,
					);
					return { inserted: 0, updated: 0 };
				}

				const result = await db.transaction(async (tx) => {
					let inserted = 0;
					let updated = 0;

					for (const plan of plans) {
						const {
							entry,
							resolvedCircleId,
							existingId,
							releasesChanged,
							searchVector,
						} = plan;
						let discographyId: number;
						let shouldReplaceReleases = false;

						if (existingId === undefined) {
							const [row] = await tx
								.insert(missingDiscography)
								.values({
									circleName: entry.circleName,
									circleId: resolvedCircleId,
									messageId: entry.messageId,
									messageIndex: entry.messageIndex,
									notes: entry.notes,
									searchVector,
								})
								.returning({ id: missingDiscography.id });

							discographyId = row.id;
							inserted += 1;
							shouldReplaceReleases = entry.releases.length > 0;
						} else {
							discographyId = existingId;
							updated += 1;

							await tx
								.update(missingDiscography)
								.set({
									circleName: entry.circleName,
									circleId: resolvedCircleId,
									notes: entry.notes,
									searchVector,
								})
								.where(eq(missingDiscography.id, existingId));

							if (releasesChanged) {
								await tx
									.delete(missingRelease)
									.where(eq(missingRelease.discographyId, existingId));
								shouldReplaceReleases = entry.releases.length > 0;
							}
						}

						if (shouldReplaceReleases && entry.releases.length > 0) {
							for (const releaseChunk of chunkIter(entry.releases, CHUNK_SIZE)) {
								await tx.insert(missingRelease).values(
									releaseChunk.map((r) => ({
										discographyId,
										format: r.format,
										formatLabel: r.formatLabel,
										content: r.content,
										position: r.position,
									})),
								);
							}
						}
					}

					return { inserted, updated };
				});

				processedCount += entryChunk.length;
				console.log(
					`[${processedCount}/${entries.length}] Synchronized missing discographies`,
				);
				return result;
			},
		);

		const iCount = chunkStats.reduce((sum, s) => sum + s.inserted, 0);
		const uCount = chunkStats.reduce((sum, s) => sum + s.updated, 0);

		await updateServerMeta(db, "last_missing_indexed");

		const totalReleases = entries.reduce((sum, e) => sum + e.releases.length, 0);
		console.log(
			`Synchronized ${entries.length} missing discographies (${totalReleases} releases).\n` +
				`  - insertions: ${iCount}\n` +
				`  - updates: ${uCount}\n` +
				`  - deletions: ${dCount}`,
		);
	}, existingDb);
}
