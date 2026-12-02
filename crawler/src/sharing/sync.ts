import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import { Pool } from "@neondatabase/serverless";

import "../utils/prelude.ts";
import { wakeupDatabase } from "../utils/db.ts";
import { readJsonFile, resolveInputPath } from "../utils/files.ts";
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import { clearRomajiCache, getRomaji, initRomaji } from "../utils/romaji.ts";
import type { ShareChannel, SharingTransformOutputPayload } from "../utils/types.ts";

import { relations } from "../../../web/src/db/relations.ts";
import { serverMeta, sharedRelease } from "../../../web/src/db/schema.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

const META_KEY_BY_CHANNEL: Record<
	ShareChannel,
	"last_misc_indexed" | "last_ost_indexed" | "last_upload_indexed"
> = {
	misc: "last_misc_indexed",
	ost: "last_ost_indexed",
	upload: "last_upload_indexed",
};

export async function syncSharing(channel: ShareChannel, inputArg?: string): Promise<void> {
	if (!process.env.DATABASE_URL) {
		throw new Error("[drizzle]: DATABASE_URL is not set");
	}

	const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
	const db = drizzle({ client: pool, relations });

	await wakeupDatabase(db);
	await initRomaji();

	const inputPath = resolveInputPath(inputArg, `dist/${channel}/transformed.json`);
	const input = await readJsonFile<SharingTransformOutputPayload>(inputPath);

	if (!Array.isArray(input.releases)) {
		throw new Error("Invalid input JSON: expected top-level 'releases' array.");
	}

	const entries = dedupeByKey(input.releases, (r) => r.messageId);
	if (entries.length === 0) {
		console.warn(`No ${channel} releases found. Nothing to sync.`);
		clearRomajiCache();
		await pool.end();
		return;
	}

	try {
		const existingRows = await db
			.select({
				id: sharedRelease.id,
				messageId: sharedRelease.messageId,
			})
			.from(sharedRelease)
			.where(eq(sharedRelease.channel, channel));

		const incomingMessageIds = new Set(entries.map((e) => e.messageId));
		const staleIds = existingRows
			.filter((row) => !incomingMessageIds.has(row.messageId))
			.map((row) => row.id);

		let deletedCount = 0;
		if (staleIds.length > 0) {
			deletedCount = staleIds.length;
			for (const chunk of chunkIter(staleIds, DELETE_CHUNK_SIZE)) {
				await db.delete(sharedRelease).where(inArray(sharedRelease.id, chunk));
			}
		}

		const batches = Array.from(chunkIter(entries, BATCH_SIZE));
		let processedCount = 0;

		await mapWithConcurrency(batches, SYNC_CONCURRENCY, 3, async (batch) => {
			const values = await Promise.all(
				batch.map(async (entry) => {
					const metaText = [
						entry.artist,
						entry.album,
						entry.event,
						entry.catalog,
						entry.genre,
					]
						.filter(Boolean)
						.join(" ");
					const notesText = entry.notes ?? "";

					const [titleRomaji, metaRomaji, notesRomaji] = await Promise.all([
						getRomaji(entry.title),
						metaText ? getRomaji(metaText) : Promise.resolve(""),
						notesText ? getRomaji(notesText) : Promise.resolve(""),
					]);

					const searchVectorExpr = sql`setweight(to_tsvector('simple', ${entry.title}), 'A')
						|| setweight(to_tsvector('simple', ${titleRomaji}), 'A')
						|| setweight(to_tsvector('simple', ${metaText}), 'B')
						|| setweight(to_tsvector('simple', ${metaRomaji}), 'B')
						|| setweight(to_tsvector('simple', ${notesText}), 'C')
						|| setweight(to_tsvector('simple', ${notesRomaji}), 'C')`;

					return {
						channel,
						messageId: entry.messageId,
						discordLink: entry.discordLink,
						postedAt: new Date(entry.postedAt),
						authorName: entry.authorName,
						title: entry.title,
						event: entry.event,
						artist: entry.artist,
						album: entry.album,
						catalog: entry.catalog,
						format: entry.format,
						formatKind: entry.formatKind,
						genre: entry.genre,
						downloadLinks: entry.downloadLinks,
						infoLinks: entry.infoLinks,
						notes: entry.notes,
						searchVector: searchVectorExpr,
					};
				}),
			);

			await db
				.insert(sharedRelease)
				.values(values)
				.onConflictDoUpdate({
					target: [sharedRelease.channel, sharedRelease.messageId],
					set: {
						discordLink: sql`excluded.discord_link`,
						postedAt: sql`excluded.posted_at`,
						authorName: sql`excluded.author_name`,
						title: sql`excluded.title`,
						event: sql`excluded.event`,
						artist: sql`excluded.artist`,
						album: sql`excluded.album`,
						catalog: sql`excluded.catalog`,
						format: sql`excluded.format`,
						formatKind: sql`excluded.format_kind`,
						genre: sql`excluded.genre`,
						downloadLinks: sql`excluded.download_links`,
						infoLinks: sql`excluded.info_links`,
						notes: sql`excluded.notes`,
						searchVector: sql`excluded.search_vector`,
					},
				});

			processedCount += batch.length;
			console.log(`[${processedCount}/${entries.length}] Synchronized ${channel} releases`);
		});

		const rn = new Date().toISOString();
		await db
			.insert(serverMeta)
			.values({ key: META_KEY_BY_CHANNEL[channel], value: rn })
			.onConflictDoUpdate({ target: serverMeta.key, set: { value: rn } });

		console.log(
			`Synchronized ${entries.length} ${channel} releases (deleted ${deletedCount} stale rows).`,
		);
	} finally {
		clearRomajiCache();
		await pool.end();
	}
}
