import { changeLogEntry, circle } from "db/schema";
import { sql } from "drizzle-orm";

import "../utils/prelude.ts";
import {
	buildWeightedSearchVector,
	deleteByIdsInChunks,
	entryKey,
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
				id: circle.id,
				name: circle.name,
			})
			.from(circle);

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
				id: changeLogEntry.id,
				messageId: changeLogEntry.messageId,
				messageIndex: changeLogEntry.messageIndex,
			})
			.from(changeLogEntry);

		const incomingKeys = new Set(entries.map((e) => entryKey(e.messageId, e.messageIndex)));
		const staleIds = existingRows
			.filter((row) => !incomingKeys.has(entryKey(row.messageId, row.messageIndex)))
			.map((row) => row.id);

		const deletedCount = staleIds.length;
		if (deletedCount > 0) {
			await deleteByIdsInChunks(
				db,
				changeLogEntry,
				changeLogEntry.id,
				staleIds,
				DELETE_CHUNK_SIZE,
			);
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
						discordLink: entry.discordLink,
						collectionLink: entry.collectionLink,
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
				.insert(changeLogEntry)
				.values(values)
				.onConflictDoUpdate({
					target: [changeLogEntry.messageId, changeLogEntry.messageIndex],
					set: {
						discordLink: sql`excluded.discord_link`,
						collectionLink: sql`excluded.collection_link`,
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
