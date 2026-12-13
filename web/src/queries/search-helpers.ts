import { takeIf, takeMapped } from "@jabascript/core";
import { type AnyColumn, sql, type SQL } from "drizzle-orm";
import * as z from "zod/mini";

import {
	DEFAULT_SORT,
	type EffectiveSortOption,
	SORT_OPTIONS,
	type SortOption,
} from "@/types/sort";

export type SortPageParam =
	| {
			cursor?: number;
			cursorValue?: string;
			cursorIsNull?: boolean;
			cursorRank?: number;
	  }
	| undefined;

export const sortOptionSchema = z.optional(z.enum(SORT_OPTIONS));

export const cursorInputFields = {
	cursor: z.optional(z.number()),
	cursorValue: z.optional(z.string()),
	cursorIsNull: z.optional(z.boolean()),
	cursorRank: z.optional(z.number()),
};

export function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, "\\$&");
}

export function normalizeSearch(search?: string): {
	sv: string | undefined;
	svs: string | undefined;
} {
	const sv = takeIf(search, (x) => x !== undefined && x !== "") ?? undefined;
	const svs = takeMapped(sv, (x) => `%${escapeLikePattern(x)}%`) ?? undefined;
	return { sv, svs };
}

export function resolveEffectiveSort(
	sort: SortOption | undefined,
	isFts: boolean,
): EffectiveSortOption {
	if (isFts && sort === undefined) return "relevance";
	return sort ?? DEFAULT_SORT;
}

type FtsTable = {
	id: AnyColumn;
	searchVector: AnyColumn;
};

export function buildFtsMatchSql<T extends FtsTable>(sv: string): (t: T) => SQL {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
	return (t: T): SQL => sql`${t.searchVector} @@ ${matchQuery}`;
}

export function buildFtsConfig<T extends FtsTable>(
	sv: string,
	cursor?: number,
	cursorRank?: number,
) {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;

	return {
		rawWhere: (t: T): SQL => {
			const match = sql`${t.searchVector} @@ ${matchQuery}`;
			if (cursor !== undefined && cursorRank !== undefined) {
				const rank = sql`ts_rank(${t.searchVector}, ${matchQuery})::float8`;
				return sql`${match} AND (${rank}, ${t.id}) < (${cursorRank}::float8, ${cursor})`;
			}

			return match;
		},
		extras: {
			rank: (t: T) => sql<number>`ts_rank(${t.searchVector}, ${matchQuery})::float8`,
		},
		orderBy: (t: T): SQL =>
			sql`ts_rank(${t.searchVector}, ${matchQuery})::float8 desc, ${t.id} desc`,
	};
}

const ISO_UTC_CURSOR_RE =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

function assertValidCursorTimestamp(raw: string): string {
	if (!ISO_UTC_CURSOR_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
		throw new Error("Invalid pagination cursor timestamp.");
	}
	return raw;
}

export type SortColumnMap = {
	id: AnyColumn;
	name: AnyColumn;
	nameNullable?: boolean;
	createdAt: AnyColumn;
	updatedAt: SQL | AnyColumn;
};

export function buildSortConfig<T>(
	sort: SortOption,
	getColumns: (t: T) => SortColumnMap,
	cursorParams: {
		cursor?: number;
		cursorValue?: string;
		cursorIsNull?: boolean;
	},
): {
	orderBy: (t: T) => SQL;
	extras?: { sortCursor: (t: T) => SQL<string> };
	cursorWhere?: (t: T) => SQL;
} {
	const { cursor, cursorValue, cursorIsNull } = cursorParams;

	switch (sort) {
		case "name_asc":
		case "name_desc": {
			const isAsc = sort === "name_asc";
			const orderBy = (t: T): SQL => {
				const c = getColumns(t);
				if (c.nameNullable) {
					return isAsc
						? sql`lower(${c.name}) asc nulls last, ${c.id} asc`
						: sql`lower(${c.name}) desc nulls last, ${c.id} desc`;
				}
				return isAsc
					? sql`lower(${c.name}) asc, ${c.id} asc`
					: sql`lower(${c.name}) desc, ${c.id} desc`;
			};

			const cursorWhere =
				cursor !== undefined && (cursorIsNull || cursorValue !== undefined)
					? (t: T): SQL => {
							const c = getColumns(t);
							if (c.nameNullable && cursorIsNull) {
								return isAsc
									? sql`lower(${c.name}) IS NULL AND ${c.id} > ${cursor}`
									: sql`lower(${c.name}) IS NULL AND ${c.id} < ${cursor}`;
							}
							const cmp = isAsc
								? sql`(lower(${c.name}), ${c.id}) > (lower(${cursorValue!}), ${cursor})`
								: sql`(lower(${c.name}), ${c.id}) < (lower(${cursorValue!}), ${cursor})`;
							return c.nameNullable ? sql`(${cmp} OR lower(${c.name}) IS NULL)` : cmp;
						}
					: undefined;

			return { orderBy, cursorWhere };
		}

		case "created_asc":
		case "created_desc":
		case "updated_asc":
		case "updated_desc": {
			const isAsc = sort === "created_asc" || sort === "updated_asc";
			const isCreated = sort === "created_asc" || sort === "created_desc";
			const pickExpr = (c: SortColumnMap) => (isCreated ? c.createdAt : c.updatedAt);

			const orderBy = (t: T): SQL => {
				const c = getColumns(t);
				const expr = pickExpr(c);
				return isAsc ? sql`${expr} asc, ${c.id} asc` : sql`${expr} desc, ${c.id} desc`;
			};

			const extras = {
				sortCursor: (t: T) => {
					const expr = pickExpr(getColumns(t));
					return sql<string>`to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
				},
			};

			let cursorWhere: ((t: T) => SQL) | undefined;
			if (cursor !== undefined && cursorValue !== undefined) {
				const validTs = assertValidCursorTimestamp(cursorValue);
				cursorWhere = (t: T): SQL => {
					const c = getColumns(t);
					const expr = pickExpr(c);
					return isAsc
						? sql`(${expr}, ${c.id}) > (${validTs}::timestamptz, ${cursor})`
						: sql`(${expr}, ${c.id}) < (${validTs}::timestamptz, ${cursor})`;
				};
			}

			return { orderBy, extras, cursorWhere };
		}
	}
}

export function getSortNextPageParam<T extends { id: number; rank?: number; sortCursor?: string }>(
	items: T[],
	pageSize: number,
	effectiveSort: EffectiveSortOption,
	getName: (item: T) => string | null,
): SortPageParam {
	if (items.length < pageSize) return undefined;
	const last = items.at(-1);
	if (!last) return undefined;

	if (effectiveSort === "relevance") {
		return { cursor: last.id, cursorRank: last.rank };
	}

	if (effectiveSort === "name_asc" || effectiveSort === "name_desc") {
		const name = getName(last);
		if (name === null) {
			return { cursor: last.id, cursorIsNull: true };
		}
		return { cursor: last.id, cursorValue: name };
	}

	return { cursor: last.id, cursorValue: last.sortCursor };
}
