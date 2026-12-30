import type { changeLogActionEnum } from "db/schema";

import type { SearchType } from "./circle";

export const CHANGE_LOG_ACTIONS = [
	"added",
	"retagged",
	"removed",
	"changed",
	"updated",
	"other",
] as const satisfies readonly (typeof changeLogActionEnum.enumValues)[number][];

export type ChangeLogAction = (typeof CHANGE_LOG_ACTIONS)[number];

export type ChangeLogActionFilter = "all" | ChangeLogAction;

export type ChangeLogSearchType = SearchType;
