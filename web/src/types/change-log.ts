import type { changeLogActionEnum } from "db/schema";

import type { SearchType } from "./circle";

export type ChangeLogAction = (typeof changeLogActionEnum.enumValues)[number];

export type ChangeLogActionFilter = "all" | ChangeLogAction;

export type ChangeLogSearchType = SearchType;
