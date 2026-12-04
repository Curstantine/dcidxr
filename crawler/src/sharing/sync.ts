import { promises as fs } from "node:fs";
import path from "node:path";

import { sharedRelease } from "db/schema";
import { eq, sql } from "drizzle-orm";

import "../utils/prelude.ts";
import {
	buildWeightedSearchVector,
	deleteByIdsInChunks,
	isManualMessageId,
	type ServerMetaKey,
	updateServerMeta,
	withSyncDb,
} from "../utils/db.ts";
import { readJsonFile, resolvePath } from "../utils/files.ts";
import { chunkIter, dedupeByKey, mapWithConcurrency } from "../utils/index.ts";
import type {
	ShareChannel,
	SharingImagesIndexPayload,
	SharingTransformOutputPayload,
} from "../utils/types.ts";

const SYNC_CONCURRENCY = 4;
const BATCH_SIZE = 200;
const DELETE_CHUNK_SIZE = 1000;

const META_KEY_BY_CHANNEL: Record<ShareChannel, ServerMetaKey> = {
	misc: "last_misc_indexed",
	ost: "last_ost_indexed",
	upload: "last_upload_indexed",
};

async function loadOptionalImagesIndex(
	imagesIndexPath: string,
): Promise<Record<string, string[]> | null> {
	try {
		await fs.access(imagesIndexPath);
	} catch {
		console.warn(
			`No images.json found at ${imagesIndexPath}; preserving existing DB images for updated rows.`,
		);
		return null;
	}

	const payload = await readJsonFile<SharingImagesIndexPayload>(imagesIndexPath);
	return payload.imagesByMessageId ?? {};
}

export async function syncSharing(channel: ShareChannel, inputArg?: string): Promise<void> {
	const inputPath = resolvePath(inputArg, `dist/${channel}/transformed.json`);
	const imagesIndexPath = path.join(path.dirname(inputPath), "images.json");
	const input = await readJsonFile<SharingTransformOutputPayload>(inputPath);
	const imagesByMessageId = await loadOptionalImagesIndex(imagesIndexPath);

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
			.filter(
				(row) =>
					!isManualMessageId(row.messageId) && !incomingMessageIds.has(row.messageId),
			)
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
						images: imagesByMessageId ? (imagesByMessageId[entry.messageId] ?? []) : [],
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
						...(imagesByMessageId ? { images: sql`excluded.images` } : {}),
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
