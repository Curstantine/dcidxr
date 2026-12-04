import { changeLog } from "db/schema";
import { sql } from "drizzle-orm";

import {
	buildWeightedSearchVector,
	deleteStaleNonManualRows,
	entryKey,
	loadCircleIdLookup,
	type SyncDb,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import type { ChangeLogTransformOutputPayload } from "../utils/types.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

function arraysEqual(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

export async function syncChangeLog(inputArg?: string, existingDb?: SyncDb): Promise<void> {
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
		const resolveCircleId = await loadCircleIdLookup(db);

		const existingRows = await db
			.select({
				id: changeLog.id,
				messageId: changeLog.messageId,
				messageIndex: changeLog.messageIndex,
				collectionMessageId: changeLog.collectionMessageId,
				postedAt: changeLog.postedAt,
				action: changeLog.action,
				circleName: changeLog.circleName,
				circleId: changeLog.circleId,
				releases: changeLog.releases,
				previousFormat: changeLog.previousFormat,
				notes: changeLog.notes,
			})
			.from(changeLog);

		const existingByKey = new Map(
			existingRows.map((row) => [entryKey(row.messageId, row.messageIndex), row]),
		);

		const incomingKeys = new Set(entries.map((e) => entryKey(e.messageId, e.messageIndex)));
		const deletedCount = await deleteStaleNonManualRows(
			db,
			changeLog,
			changeLog.id,
			existingRows,
			(row) => incomingKeys.has(entryKey(row.messageId, row.messageIndex)),
			DELETE_CHUNK_SIZE,
		);

		const changedEntries = entries.filter((entry) => {
			const existing = existingByKey.get(entryKey(entry.messageId, entry.messageIndex));
			if (!existing) return true;

			const resolvedCircleId = resolveCircleId(entry.circleName);
			return (
				existing.collectionMessageId !== entry.collectionMessageId ||
				existing.postedAt.getTime() !== new Date(entry.postedAt).getTime() ||
				existing.action !== entry.action ||
				existing.circleName !== entry.circleName ||
				existing.circleId !== resolvedCircleId ||
				existing.previousFormat !== entry.previousFormat ||
				existing.notes !== entry.notes ||
				!arraysEqual(existing.releases, entry.releases)
			);
		});

		const batches = Array.from(chunkIter(changedEntries, BATCH_SIZE));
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
			console.log(
				`[${processedCount}/${changedEntries.length}] Synchronized change-log entries`,
			);
		});

		await updateServerMeta(db, "last_change_log_indexed");

		console.log(
			`Synchronized ${entries.length} change-log entries (${changedEntries.length} changed, ${deletedCount} stale deleted).`,
		);
	}, existingDb);
}
