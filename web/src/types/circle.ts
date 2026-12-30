import type { circleStatusEnum } from "db/schema";

export const CIRCLE_STATUSES = [
	"missing",
	"incomplete",
	"complete",
] as const satisfies readonly (typeof circleStatusEnum.enumValues)[number][];

export type CircleStatus = (typeof CIRCLE_STATUSES)[number];

export type SearchType = "release" | "circle" | "all";

export type CollectionsLayout = "tree" | "grid";
