import type { missingFormatEnum } from "db/schema";

import type { SearchType } from "./circle";

export const MISSING_FORMATS = [
	"any",
	"lossless",
	"log100",
	"other",
] as const satisfies readonly (typeof missingFormatEnum.enumValues)[number][];

export type MissingFormat = (typeof MISSING_FORMATS)[number];

export type MissingFormatFilter = "all" | MissingFormat;

export type MissingSearchType = SearchType;
