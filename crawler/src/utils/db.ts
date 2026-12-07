import { wait } from "@jabascript/core";
import { Pool } from "@neondatabase/serverless";
import { relations } from "db/relations";
import { collectionCircle, serverMeta, type serverMetaKeyEnum } from "db/schema";
import { inArray, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import { chunkIter, formatError } from "./index.ts";
import { clearRomajiCache, getRomaji, hasJapanese, initRomaji } from "./romaji.ts";

function createDb(pool: Pool) {
	return drizzle({ client: pool, relations });
}

export type CrawlerDb = ReturnType<typeof createDb>;
export type ServerMetaKey = (typeof serverMetaKeyEnum.enumValues)[number];

export const MANUAL_MESSAGE_ID_PREFIX = "manual-";

export function isManualMessageId(messageId: string): boolean {
	return messageId.startsWith(MANUAL_MESSAGE_ID_PREFIX);
}

export function entryKey(messageId: string, messageIndex: number): string {
	return `${messageId}:${messageIndex}`;
}

export async function wakeupDatabase(db: CrawlerDb, retries = 3): Promise<void> {
	for (let i = 0; i < retries; i++) {
		try {
			console.log("Checking database connection (waking up if asleep)...");
			await db.execute(sql`SELECT 1`);
			console.log("Database is awake and ready!");
			return;
		} catch (error) {
			console.warn(
				`Connection failed (Attempt ${i + 1}/${retries}): ${formatError(error)}. Retrying in 1 second...`,
			);
			await wait(1000);
		}
	}
	throw new Error("Failed to wake up the database after multiple attempts.");
}

export async function withDb<T>(
	fn: (db: CrawlerDb) => Promise<T>,
	existingDb?: CrawlerDb,
): Promise<T> {
	if (existingDb) {
		return await fn(existingDb);
	}

	if (!process.env.DATABASE_URL) {
		throw new Error("[drizzle]: DATABASE_URL is not set");
	}

	const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
	const db = createDb(pool);

	try {
		await wakeupDatabase(db);
		await initRomaji();
		return await fn(db);
	} finally {
		clearRomajiCache();
		await pool.end();
	}
}

export async function updateServerMeta(db: CrawlerDb, key: ServerMetaKey): Promise<void> {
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
		const unique = Array.from(new Set(input.filter((t) => t.length > 0)));
		if (unique.length === 0) return { text: "", romaji: "" };

		const japaneseOnly = unique.filter(hasJapanese);
		const romajiParts =
			japaneseOnly.length > 0 ? await Promise.all(japaneseOnly.map((t) => getRomaji(t))) : [];
		return { text: unique.join(" "), romaji: romajiParts.join(" ") };
	}

	if (input.length === 0) return { text: "", romaji: "" };
	return {
		text: input,
		romaji: hasJapanese(input) ? await getRomaji(input) : "",
	};
}

export async function buildWeightedSearchVector({
	a,
	b,
	c,
}: {
	a?: string | string[];
	b?: string | string[];
	c?: string | string[];
}): Promise<SQL> {
	const [wa, wb, wc] = await Promise.all([
		toSearchTextAndRomaji(a),
		toSearchTextAndRomaji(b),
		toSearchTextAndRomaji(c),
	]);

	const parts: SQL[] = [];
	const entries = [
		{ weight: "A", data: wa },
		{ weight: "B", data: wb },
		{ weight: "C", data: wc },
	] as const;

	for (const { weight, data } of entries) {
		if (data.text.length > 0) {
			parts.push(
				sql`setweight(to_tsvector('simple', ${data.text}), ${sql.raw(`'${weight}'`)})`,
			);
		}
		if (data.romaji.length > 0 && data.romaji !== data.text) {
			parts.push(
				sql`setweight(to_tsvector('simple', ${data.romaji}), ${sql.raw(`'${weight}'`)})`,
			);
		}
	}

	if (parts.length === 0) {
		return sql`''::tsvector`;
	}

	return sql.join(parts, sql` || `);
}

export async function deleteByIdsInChunks<TId>(
	dbOrTx: Pick<CrawlerDb, "delete">,
	table: PgTable,
	idColumn: PgColumn,
	ids: TId[],
	chunkSize = 1000,
): Promise<void> {
	for (const chunk of chunkIter(ids, chunkSize)) {
		await dbOrTx.delete(table).where(inArray(idColumn, chunk));
	}
}

export async function deleteStaleNonManualRows<TRow extends { id: TId; messageId: string }, TId>(
	db: CrawlerDb,
	table: PgTable,
	idColumn: PgColumn,
	existingRows: TRow[],
	shouldKeep: (row: TRow) => boolean,
	chunkSize = 1000,
): Promise<number> {
	const staleIds = existingRows
		.filter((row) => !isManualMessageId(row.messageId) && !shouldKeep(row))
		.map((row) => row.id);

	if (staleIds.length > 0) {
		await deleteByIdsInChunks(db, table, idColumn, staleIds, chunkSize);
	}

	return staleIds.length;
}

export async function loadCircleIdLookup(
	db: CrawlerDb,
): Promise<(circleName: string | null | undefined) => number | null> {
	const circles = await db
		.select({ id: collectionCircle.id, name: collectionCircle.name })
		.from(collectionCircle);

	const circleIdByName = new Map<string, number>();
	for (const circle of circles) {
		circleIdByName.set(circle.name.trim().toLowerCase(), circle.id);
	}

	return (circleName: string | null | undefined): number | null => {
		if (!circleName) return null;
		const normalized = circleName.trim().toLowerCase();
		if (!normalized) return null;

		const exact = circleIdByName.get(normalized);
		if (exact !== undefined) return exact;

		const parenIdx = normalized.indexOf(" (");
		if (parenIdx > 0) {
			const baseName = normalized.slice(0, parenIdx).trim();
			return circleIdByName.get(baseName) ?? null;
		}

		return null;
	};
}
