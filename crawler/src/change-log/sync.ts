import { inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import { Pool } from "@neondatabase/serverless";

import "../utils/prelude.ts";
import { wakeupDatabase } from "../utils/db.ts";
import { readJsonFile, resolveInputPath } from "../utils/files.ts";
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import { clearRomajiCache, getRomaji, initRomaji } from "../utils/romaji.ts";
import type { ChangeLogTransformOutputPayload } from "../utils/types.ts";

import { relations } from "../../../web/src/db/relations.ts";
import { changeLogEntry, circle, serverMeta } from "../../../web/src/db/schema.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

function entryKey(messageId: string, messageIndex: number): string {
	return `${messageId}:${messageIndex}`;
}

export async function syncChangeLog(inputArg?: string): Promise<void> {
	if (!process.env.DATABASE_URL) {
		throw new Error("[drizzle]: DATABASE_URL is not set");
	}

	const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
	const db = drizzle({ client: pool, relations });

	await wakeupDatabase(db);
	await initRomaji();

	const inputPath = resolveInputPath(inputArg, "dist/change-log/transformed.json");
	const input = await readJsonFile<ChangeLogTransformOutputPayload>(inputPath);

	if (!Array.isArray(input.entries)) {
		throw new Error("Invalid input JSON: expected top-level 'entries' array.");
	}

	const entries = dedupeByKey(input.entries, (e) => entryKey(e.messageId, e.messageIndex));
	if (entries.length === 0) {
		console.warn("No change-log entries found. Nothing to sync.");
		clearRomajiCache();
		await pool.end();
		return;
	}

	try {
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

		let deletedCount = 0;
		if (staleIds.length > 0) {
			deletedCount = staleIds.length;
			for (const chunk of chunkIter(staleIds, DELETE_CHUNK_SIZE)) {
				await db.delete(changeLogEntry).where(inArray(changeLogEntry.id, chunk));
			}
		}

		const batches = Array.from(chunkIter(entries, BATCH_SIZE));
		let processedCount = 0;

		await mapWithConcurrency(batches, SYNC_CONCURRENCY, 3, async (batch) => {
			const values = await Promise.all(
				batch.map(async (entry) => {
					const circleText = entry.circleName ?? "";
					const releasesText = entry.releases.join(" ");
					const extraText = [entry.previousFormat, entry.notes].filter(Boolean).join(" ");

					const [circleRomaji, releasesRomaji, extraRomaji] = await Promise.all([
						circleText ? getRomaji(circleText) : Promise.resolve(""),
						releasesText ? getRomaji(releasesText) : Promise.resolve(""),
						extraText ? getRomaji(extraText) : Promise.resolve(""),
					]);

					const searchVectorExpr = sql`setweight(to_tsvector('simple', ${circleText}), 'A')
						|| setweight(to_tsvector('simple', ${circleRomaji}), 'A')
						|| setweight(to_tsvector('simple', ${releasesText}), 'B')
						|| setweight(to_tsvector('simple', ${releasesRomaji}), 'B')
						|| setweight(to_tsvector('simple', ${extraText}), 'C')
						|| setweight(to_tsvector('simple', ${extraRomaji}), 'C')`;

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
						searchVector: searchVectorExpr,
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

		const rn = new Date().toISOString();
		await db
			.insert(serverMeta)
			.values({ key: "last_change_log_indexed", value: rn })
			.onConflictDoUpdate({ target: serverMeta.key, set: { value: rn } });

		console.log(
			`Synchronized ${entries.length} change-log entries (deleted ${deletedCount} stale rows).`,
		);
	} finally {
		clearRomajiCache();
		await pool.end();
	}
}
