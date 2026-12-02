import type { shareChannelEnum, shareFormatKindEnum } from "db/schema";

export type ShareChannel = (typeof shareChannelEnum.enumValues)[number];

export type ShareFormatKind = (typeof shareFormatKindEnum.enumValues)[number];

export type ShareFormatFilter = "all" | ShareFormatKind;

export type ShareSearchType = "all" | "artist" | "title" | "event";
