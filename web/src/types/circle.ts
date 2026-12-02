import type { circleStatusEnum } from "db/schema";

export type CircleStatus = (typeof circleStatusEnum.enumValues)[number];

export type SearchType = "release" | "circle" | "all";
