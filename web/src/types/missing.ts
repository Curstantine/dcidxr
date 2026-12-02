import type { missingFormatEnum } from "db/schema";

export type MissingFormat = (typeof missingFormatEnum.enumValues)[number];

export type MissingFormatFilter = "all" | MissingFormat;

export type MissingSearchType = "all" | "circle" | "release";
