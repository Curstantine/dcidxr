import { wait } from "@jabascript/core";
import { Pool } from "@neondatabase/serverless";
import { relations } from "db/relations";
import { serverMeta, type serverMetaKeyEnum } from "db/schema";
import { inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import { chunkIter } from "./index.ts";
import { clearRomajiCache, getRomaji, initRomaji } from "./romaji.ts";

function createSyncDb(pool: Pool) {
	return drizzle({ client: pool, relations });
}

export type SyncDb = ReturnType<typeof createSyncDb>;
export type ServerMetaKey = (typeof serverMetaKeyEnum.enumValues)[number];

export const MANUAL_MESSAGE_ID_PREFIX = "manual-";

export function isManualMessageId(messageId: string): boolean {
	return messageId.startsWith(MANUAL_MESSAGE_ID_PREFIX);
}

export function entryKey(messageId: string, messageIndex: number): string {
	return `${messageId}:${messageIndex}`;
}

export async function wakeupDatabase(db: SyncDb, retries = 3): Promise<void> {
	for (let i = 0; i < retries; i++) {
		try {
			console.log("Checking database connection (waking up if asleep)...");
			await db.execute(sql`SELECT 1`);
			console.log("Database is awake and ready!");
			return;
		} catch {
			console.warn(
				`Connection failed (Attempt ${i + 1}/${retries}). Retrying in 1 second...`,
			);
			await wait(1000);
		}
	}
	throw new Error("Failed to wake up the database after multiple attempts.");
}

export async function withSyncDb<T>(fn: (db: SyncDb) => Promise<T>): Promise<T> {
	if (!process.env.DATABASE_URL) {
		throw new Error("[drizzle]: DATABASE_URL is not set");
	}

	const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
	const db = createSyncDb(pool);

	try {
		await wakeupDatabase(db);
		await initRomaji();
		return await fn(db);
	} finally {
		clearRomajiCache();
		await pool.end();
	}
}

export async function updateServerMeta(db: SyncDb, key: ServerMetaKey): Promise<void> {
	const value = new Date().toISOString();
	await db
		.insert(serverMeta)
		.values({ key, value })
		.onConflictDoUpdate({ target: serverMeta.key, set: { value } });
}

async function toSearchTextAndRomaji(input: string | string[] | undefined): Promise<{
	text: string;
	romaji: string;
}> {
	if (input === undefined) return { text: "", romaji: "" };

	if (Array.isArray(input)) {
		const nonEmpty = input.filter((t) => t.length > 0);
		if (nonEmpty.length === 0) return { text: "", romaji: "" };
		const romajiParts = await Promise.all(nonEmpty.map((t) => getRomaji(t)));
		return { text: nonEmpty.join(" "), romaji: romajiParts.join(" ") };
	}

	if (input.length === 0) return { text: "", romaji: "" };
	return { text: input, romaji: await getRomaji(input) };
}

export async function buildWeightedSearchVector({
	a,
	b,
	c,
}: {
	a?: string | string[];
	b?: string | string[];
	c?: string | string[];
}) {
	const [wa, wb, wc] = await Promise.all([
		toSearchTextAndRomaji(a),
		toSearchTextAndRomaji(b),
		toSearchTextAndRomaji(c),
	]);

	return sql`setweight(to_tsvector('simple', ${wa.text}), 'A')
		|| setweight(to_tsvector('simple', ${wa.romaji}), 'A')
		|| setweight(to_tsvector('simple', ${wb.text}), 'B')
		|| setweight(to_tsvector('simple', ${wb.romaji}), 'B')
		|| setweight(to_tsvector('simple', ${wc.text}), 'C')
		|| setweight(to_tsvector('simple', ${wc.romaji}), 'C')`;
}

export async function deleteByIdsInChunks<TId>(
	dbOrTx: Pick<SyncDb, "delete">,
	table: PgTable,
	idColumn: PgColumn,
	ids: TId[],
	chunkSize = 1000,
): Promise<void> {
	for (const chunk of chunkIter(ids, chunkSize)) {
		await dbOrTx.delete(table).where(inArray(idColumn, chunk));
	}
}
