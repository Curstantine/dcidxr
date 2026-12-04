import { takeIf, takeMapped } from "@jabascript/core";
import { type AnyColumn, sql, type SQL } from "drizzle-orm";

export type IdRankPageParam = { cursor?: number; cursorRank?: number } | undefined;

export type PostedAtRankPageParam =
	| { cursor?: number; cursorPostedAt?: string; cursorRank?: number }
	| undefined;

export function normalizeSearch(search?: string): {
	sv: string | undefined;
	svs: string | undefined;
} {
	const sv = takeIf(search, (x) => x !== undefined && x !== "") ?? undefined;
	const svs = takeMapped(sv, (x) => `%${x}%`) ?? undefined;
	return { sv, svs };
}

type FtsTable = {
	id: AnyColumn;
	searchVector: AnyColumn;
};

export function buildFtsConfig<T extends FtsTable>(
	sv: string,
	cursor?: number,
	cursorRank?: number,
) {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;

	return {
		rawWhere: (t: T): SQL => {
			const match = sql`${t.searchVector} @@ ${matchQuery}`;
			const rank = sql`ts_rank(${t.searchVector}, ${matchQuery})::float8`;
			const afterCursor =
				cursor !== undefined && cursorRank !== undefined
					? sql`(${rank}, ${t.id}) < (${cursorRank}::float8, ${cursor})`
					: sql`true`;

			return sql`${match} AND ${afterCursor}`;
		},
		extras: {
			rank: (t: T) => sql<number>`ts_rank(${t.searchVector}, ${matchQuery})::float8`,
		},
		orderBy: (t: T): SQL =>
			sql`ts_rank(${t.searchVector}, ${matchQuery})::float8 desc, ${t.id} desc`,
	};
}

type PostedAtTable = {
	id: AnyColumn;
	postedAt: AnyColumn;
};

export function buildPostedAtCursorSql<T extends PostedAtTable>(
	t: T,
	cursor: number,
	cursorPostedAt: string,
): SQL {
	const cursorDate = new Date(cursorPostedAt);
	if (Number.isNaN(cursorDate.getTime())) {
		throw new Error("Invalid pagination cursor timestamp.");
	}
	return sql`(${t.postedAt}, ${t.id}) < (${cursorDate}, ${cursor})`;
}

export function getIdRankNextPageParam<T extends { id: number; rank?: number }>(
	items: T[],
	pageSize: number,
): IdRankPageParam {
	if (items.length < pageSize) return undefined;
	const last = items.at(-1);
	if (!last) return undefined;
	return { cursor: last.id, cursorRank: last.rank };
}

export function getPostedAtRankNextPageParam<
	T extends { id: number; postedAt: Date | string; rank?: number },
>(items: T[], pageSize: number): PostedAtRankPageParam {
	if (items.length < pageSize) return undefined;
	const last = items.at(-1);
	if (!last) return undefined;
	const postedAt =
		last.postedAt instanceof Date ? last.postedAt.toISOString() : String(last.postedAt);
	return { cursor: last.id, cursorPostedAt: postedAt, cursorRank: last.rank };
}
