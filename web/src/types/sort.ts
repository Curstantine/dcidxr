export const SORT_OPTIONS = [
	"name_asc",
	"name_desc",
	"created_desc",
	"created_asc",
	"updated_desc",
	"updated_asc",
] as const;

export type SortOption = (typeof SORT_OPTIONS)[number];

export type EffectiveSortOption = SortOption | "relevance";

export const DEFAULT_SORT: SortOption = "created_desc";
