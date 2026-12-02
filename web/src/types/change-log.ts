import type { changeLogActionEnum } from "db/schema";

export type ChangeLogAction = (typeof changeLogActionEnum.enumValues)[number];

export type ChangeLogActionFilter = "all" | ChangeLogAction;

export type ChangeLogSearchType = "all" | "circle" | "release";
