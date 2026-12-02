export type ChangeLogAction = "added" | "retagged" | "removed" | "changed" | "updated" | "other";

export type ChangeLogActionFilter = "all" | ChangeLogAction;

export type ChangeLogSearchType = "all" | "circle" | "release";
