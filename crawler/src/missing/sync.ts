import { existsSync } from "node:fs";

import { collectionCircle, missingDiscography, missingRelease } from "db/schema";
import { eq } from "drizzle-orm";

import "../utils/prelude.ts";
import {
	buildWeightedSearchVector,
	deleteByIdsInChunks,
	entryKey,
	isManualMessageId,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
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

export async function syncMissing(inputArg?: string, collectionsArg?: string): Promise<void> {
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

	const collections = existsSync(collectionsPath)
		? await readJsonFile<TransformOutputPayload>(collectionsPath)
		: null;

	await withSyncDb(async (db) => {
		const existingCircles = await db
			.select({
				id: collectionCircle.id,
				name: collectionCircle.name,
			})
			.from(collectionCircle);

		const circleIdByLowerName = new Map<string, number>();
		for (const c of existingCircles) {
			circleIdByLowerName.set(c.name.trim().toLowerCase(), c.id);
		}

		const circleIdByMessageId = new Map<string, number>();
		if (collections && Array.isArray(collections.groups)) {
			for (const group of collections.groups) {
				if (!group.missingMessageId) continue;
				const circleId = circleIdByLowerName.get(group.circle.trim().toLowerCase());
				if (circleId !== undefined) {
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
			const byName = circleIdByLowerName.get(entry.circleName.trim().toLowerCase());
			if (byName !== undefined) return byName;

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

		const staleIds = existingRows
			.filter(
				(row) =>
					!isManualMessageId(row.messageId) &&
					!incomingKeys.has(entryKey(row.messageId, row.messageIndex)),
			)
			.map((row) => row.id);

		let dCount = 0;
		if (staleIds.length > 0) {
			dCount = staleIds.length;
			await deleteByIdsInChunks(
				db,
				missingDiscography,
				missingDiscography.id,
				staleIds,
				CHUNK_SIZE,
			);
		}

		let iCount = 0;
		let uCount = 0;
		let processedCount = 0;

		const entryChunks = Array.from(chunkIter(entries, TX_CHUNK_SIZE));

		await mapWithConcurrency(entryChunks, SYNC_CONCURRENCY, 3, async (entryChunk) => {
			await db.transaction(async (tx) => {
				for (const entry of entryChunk) {
					const resolvedCircleId = resolveCircleId(entry);
					const searchVectorExpr = await buildWeightedSearchVector({
						a: entry.circleName,
						b: entry.releases.map((r) => r.content),
						c: entry.notes ?? "",
					});

					const key = entryKey(entry.messageId, entry.messageIndex);
					const existing = existingByKey.get(key);

					let discographyId: number;
					let shouldReplaceReleases = false;

					if (!existing) {
						const [inserted] = await tx
							.insert(missingDiscography)
							.values({
								circleName: entry.circleName,
								circleId: resolvedCircleId,
								messageId: entry.messageId,
								messageIndex: entry.messageIndex,
								notes: entry.notes,
								searchVector: searchVectorExpr,
							})
							.returning({ id: missingDiscography.id });

						discographyId = inserted.id;
						iCount += 1;
						shouldReplaceReleases = entry.releases.length > 0;
					} else {
						discographyId = existing.id;

						await tx
							.update(missingDiscography)
							.set({
								circleName: entry.circleName,
								circleId: resolvedCircleId,
								notes: entry.notes,
								searchVector: searchVectorExpr,
							})
							.where(eq(missingDiscography.id, existing.id));

						const existingReleases = await tx
							.select({
								format: missingRelease.format,
								formatLabel: missingRelease.formatLabel,
								content: missingRelease.content,
								position: missingRelease.position,
							})
							.from(missingRelease)
							.where(eq(missingRelease.discographyId, existing.id))
							.orderBy(missingRelease.position);

						const incomingSig = buildReleasesSignature(entry.releases);
						const existingSig = buildReleasesSignature(existingReleases);

						if (incomingSig !== existingSig) {
							await tx
								.delete(missingRelease)
								.where(eq(missingRelease.discographyId, existing.id));
							shouldReplaceReleases = entry.releases.length > 0;
							uCount += 1;
						} else if (
							existing.circleName !== entry.circleName ||
							existing.circleId !== resolvedCircleId ||
							existing.notes !== entry.notes
						) {
							uCount += 1;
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

					processedCount += 1;
				}
			});

			console.log(`[${processedCount}/${entries.length}] Synchronized missing discographies`);
		});

		await updateServerMeta(db, "last_missing_indexed");

		const totalReleases = entries.reduce((sum, e) => sum + e.releases.length, 0);
		console.log(
			`Synchronized ${entries.length} missing discographies (${totalReleases} releases).\n` +
				`  - insertions: ${iCount}\n` +
				`  - updates: ${uCount}\n` +
				`  - deletions: ${dCount}`,
		);
	});
}
