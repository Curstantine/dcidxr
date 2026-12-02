import { sharedRelease } from "db/schema";
import { eq, sql } from "drizzle-orm";

import "../utils/prelude.ts";
import {
	buildWeightedSearchVector,
	deleteByIdsInChunks,
	type ServerMetaKey,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import type { ShareChannel, SharingTransformOutputPayload } from "../utils/types.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

const META_KEY_BY_CHANNEL: Record<ShareChannel, ServerMetaKey> = {
	misc: "last_misc_indexed",
	ost: "last_ost_indexed",
	upload: "last_upload_indexed",
};

export async function syncSharing(channel: ShareChannel, inputArg?: string): Promise<void> {
	const inputPath = resolvePath(inputArg, `dist/${channel}/transformed.json`);
	const input = await readJsonFile<SharingTransformOutputPayload>(inputPath);

	if (!Array.isArray(input.releases)) {
		throw new Error("Invalid input JSON: expected top-level 'releases' array.");
	}

	const entries = dedupeByKey(input.releases, (r) => r.messageId);
	if (entries.length === 0) {
		console.warn(`No ${channel} releases found. Nothing to sync.`);
		return;
	}

	await withSyncDb(async (db) => {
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

		const deletedCount = staleIds.length;
		if (deletedCount > 0) {
			await deleteByIdsInChunks(
				db,
				sharedRelease,
				sharedRelease.id,
				staleIds,
				DELETE_CHUNK_SIZE,
			);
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

					const searchVector = await buildWeightedSearchVector({
						a: entry.title,
						b: metaText,
						c: entry.notes ?? "",
					});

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
						searchVector,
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

		await updateServerMeta(db, META_KEY_BY_CHANNEL[channel]);

		console.log(
			`Synchronized ${entries.length} ${channel} releases (deleted ${deletedCount} stale rows).`,
		);
	});
}
