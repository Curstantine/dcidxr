import type { circleStatusEnum } from "db/schema";

export type CircleStatus = (typeof circleStatusEnum.enumValues)[number];

export type SearchType = "release" | "circle" | "all";

export type CollectionsLayout = "tree" | "grid";
