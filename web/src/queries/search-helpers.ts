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

export const trimmedSearchSchema = z.optional(z.string().check(z.trim()));

export const circleReleaseSearchFields = {
	search: trimmedSearchSchema,
	searchType: z._default(z.optional(z.enum(["all", "circle", "release"])), "all"),
};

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
	const sv = search || undefined;
	const svs = sv ? `%${escapeLikePattern(sv)}%` : undefined;
	return { sv, svs };
}

export function resolveEffectiveSort(
	sort: SortOption | undefined,
	hasSearch: boolean,
): EffectiveSortOption {
	if (hasSearch && sort === undefined) return "relevance";
	return sort ?? DEFAULT_SORT;
}

export type SearchWeight = "a" | "b" | "c" | "d";

type FtsTable = {
	id: AnyColumn;
	searchVector: AnyColumn;
};

function weightFilterLiteral(weight: SearchWeight) {
	return sql.raw(`'{${weight}}'`);
}

export function buildFtsMatchSql<T extends FtsTable>(
	sv: string,
	weight?: SearchWeight,
): (t: T) => SQL {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
	if (!weight) {
		return (t: T): SQL => sql`${t.searchVector} @@ ${matchQuery}`;
	}
	const weightFilter = weightFilterLiteral(weight);
	return (t: T): SQL =>
		sql`(${t.searchVector} @@ ${matchQuery} AND ts_filter(${t.searchVector}, ${weightFilter}) @@ ${matchQuery})`;
}

export function buildHybridFieldMatchSql<T extends FtsTable>(
	sv: string,
	svs: string,
	getColumn: (t: T) => AnyColumn,
	weight: SearchWeight,
): (t: T) => SQL {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
	const weightFilter = weightFilterLiteral(weight);
	return (t: T): SQL =>
		sql`(${getColumn(t)} ILIKE ${svs} OR (${t.searchVector} @@ ${matchQuery} AND ts_filter(${t.searchVector}, ${weightFilter}) @@ ${matchQuery}))`;
}

export function buildFtsRankSql<T extends FtsTable>(
	sv: string,
	weight?: SearchWeight,
): (t: T) => SQL<number> {
	const matchQuery = sql`websearch_to_tsquery('simple', ${sv})`;
	if (!weight) {
		return (t: T) => sql<number>`ts_rank(${t.searchVector}, ${matchQuery})::float8`;
	}
	const weightFilter = weightFilterLiteral(weight);
	return (t: T) =>
		sql<number>`ts_rank(ts_filter(${t.searchVector}, ${weightFilter}), ${matchQuery})::float8`;
}

const ISO_UTC_CURSOR_RE =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

function assertValidCursorTimestamp(raw: string): string {
	if (!ISO_UTC_CURSOR_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
		throw new Error("Invalid pagination cursor timestamp.");
	}
	return raw;
}

type SortColumnMap = {
	id: AnyColumn;
	name: AnyColumn;
	nameNullable?: boolean;
	createdAt: AnyColumn;
	updatedAt: SQL | AnyColumn;
};

export type QueryTable<TFindMany extends (...args: never[]) => unknown> = Parameters<
	Extract<
		NonNullable<NonNullable<Parameters<TFindMany>["0"]>["orderBy"]>,
		(...args: never[]) => unknown
	>
>[0];

export function applySearchAndSort<T extends FtsTable>({
	effectiveSort,
	searchWeight,
	searchFilter,
	sv,
	cursor,
	cursorValue,
	cursorIsNull,
	cursorRank,
	getColumns,
	extraRawFilters,
}: {
	effectiveSort: EffectiveSortOption;
	searchWeight?: SearchWeight;
	searchFilter?: (t: T) => SQL;
	sv: string | undefined;
	cursor?: number;
	cursorValue?: string;
	cursorIsNull?: boolean;
	cursorRank?: number;
	getColumns: (t: T) => SortColumnMap;
	extraRawFilters?: Array<(t: T) => SQL>;
}): {
	rawWhere?: (t: T) => SQL;
	extras?: { rank: (t: T) => SQL<number> } | { sortCursor: (t: T) => SQL<string> };
	orderBy: (t: T) => SQL;
} {
	const matchFn =
		sv !== undefined ? (searchFilter ?? buildFtsMatchSql<T>(sv, searchWeight)) : undefined;

	if (effectiveSort === "relevance") {
		const rankFn = buildFtsRankSql<T>(sv!, searchWeight);
		const rawFilters: Array<(t: T) => SQL> = [matchFn!, ...(extraRawFilters ?? [])];
		if (cursor !== undefined && cursorRank !== undefined) {
			rawFilters.push(
				(t: T): SQL => sql`(${rankFn(t)}, ${t.id}) < (${cursorRank}::float8, ${cursor})`,
			);
		}
		return {
			rawWhere: (t: T) =>
				sql.join(
					rawFilters.map((fn) => fn(t)),
					sql` AND `,
				),
			extras: { rank: rankFn },
			orderBy: (t: T): SQL => sql`${rankFn(t)} desc, ${t.id} desc`,
		};
	}

	const sortConfig = buildSortConfig<T>(effectiveSort, getColumns, {
		cursor,
		cursorValue,
		cursorIsNull,
	});

	const rawFilters: Array<(t: T) => SQL> = [...(extraRawFilters ?? [])];
	if (matchFn) rawFilters.push(matchFn);
	if (sortConfig.cursorWhere) rawFilters.push(sortConfig.cursorWhere);
	if (rawFilters.length === 0) {
		return { rawWhere: undefined, extras: sortConfig.extras, orderBy: sortConfig.orderBy };
	}

	return {
		rawWhere: (t: T) =>
			sql.join(
				rawFilters.map((fn) => fn(t)),
				sql` AND `,
			),
		extras: sortConfig.extras,
		orderBy: sortConfig.orderBy,
	};
}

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

export function getSortNextPageParam<T extends { id: number }>(
	items: T[],
	pageSize: number,
	effectiveSort: EffectiveSortOption,
	getName: (item: T) => string | null,
): SortPageParam {
	if (items.length < pageSize) return undefined;
	const last = items.at(-1) as (T & { rank?: number; sortCursor?: string }) | undefined;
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
