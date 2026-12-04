import { changeLog, collectionCircle } from "db/schema";
import { sql } from "drizzle-orm";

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
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import type { ChangeLogTransformOutputPayload } from "../utils/types.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

export async function syncChangeLog(inputArg?: string): Promise<void> {
	const inputPath = resolvePath(inputArg, "dist/change-log/transformed.json");
	const input = await readJsonFile<ChangeLogTransformOutputPayload>(inputPath);

	if (!Array.isArray(input.entries)) {
		throw new Error("Invalid input JSON: expected top-level 'entries' array.");
	}

	const entries = dedupeByKey(input.entries, (e) => entryKey(e.messageId, e.messageIndex));
	if (entries.length === 0) {
		console.warn("No change-log entries found. Nothing to sync.");
		return;
	}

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

		const resolveCircleId = (circleName: string | null): number | null => {
			if (!circleName) return null;
			const lower = circleName.trim().toLowerCase();
			const exact = circleIdByLowerName.get(lower);
			if (exact !== undefined) return exact;

			const parenIdx = lower.indexOf(" (");
			if (parenIdx > 0) {
				const base = lower.slice(0, parenIdx).trim();
				const byBase = circleIdByLowerName.get(base);
				if (byBase !== undefined) return byBase;
			}

			return null;
		};

		const existingRows = await db
			.select({
				id: changeLog.id,
				messageId: changeLog.messageId,
				messageIndex: changeLog.messageIndex,
			})
			.from(changeLog);

		const incomingKeys = new Set(entries.map((e) => entryKey(e.messageId, e.messageIndex)));
		const staleIds = existingRows
			.filter(
				(row) =>
					!isManualMessageId(row.messageId) &&
					!incomingKeys.has(entryKey(row.messageId, row.messageIndex)),
			)
			.map((row) => row.id);

		const deletedCount = staleIds.length;
		if (deletedCount > 0) {
			await deleteByIdsInChunks(db, changeLog, changeLog.id, staleIds, DELETE_CHUNK_SIZE);
		}

		const batches = Array.from(chunkIter(entries, BATCH_SIZE));
		let processedCount = 0;

		await mapWithConcurrency(batches, SYNC_CONCURRENCY, 3, async (batch) => {
			const values = await Promise.all(
				batch.map(async (entry) => {
					const extraText = [entry.previousFormat, entry.notes].filter(Boolean).join(" ");
					const searchVector = await buildWeightedSearchVector({
						a: entry.circleName ?? "",
						b: entry.releases,
						c: extraText,
					});

					return {
						messageId: entry.messageId,
						messageIndex: entry.messageIndex,
						collectionMessageId: entry.collectionMessageId,
						postedAt: new Date(entry.postedAt),
						action: entry.action,
						circleName: entry.circleName,
						circleId: resolveCircleId(entry.circleName),
						releases: entry.releases,
						previousFormat: entry.previousFormat,
						notes: entry.notes,
						searchVector,
					};
				}),
			);

			await db
				.insert(changeLog)
				.values(values)
				.onConflictDoUpdate({
					target: [changeLog.messageId, changeLog.messageIndex],
					set: {
						collectionMessageId: sql`excluded.collection_message_id`,
						postedAt: sql`excluded.posted_at`,
						action: sql`excluded.action`,
						circleName: sql`excluded.circle_name`,
						circleId: sql`excluded.circle_id`,
						releases: sql`excluded.releases`,
						previousFormat: sql`excluded.previous_format`,
						notes: sql`excluded.notes`,
						searchVector: sql`excluded.search_vector`,
					},
				});

			processedCount += batch.length;
			console.log(`[${processedCount}/${entries.length}] Synchronized change-log entries`);
		});

		await updateServerMeta(db, "last_change_log_indexed");

		console.log(
			`Synchronized ${entries.length} change-log entries (deleted ${deletedCount} stale rows).`,
		);
	});
}
