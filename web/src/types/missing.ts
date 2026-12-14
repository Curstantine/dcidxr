import type { missingFormatEnum } from "db/schema";

import type { SearchType } from "./circle";

export type MissingFormat = (typeof missingFormatEnum.enumValues)[number];

export type MissingFormatFilter = "all" | MissingFormat;

export type MissingSearchType = SearchType;
