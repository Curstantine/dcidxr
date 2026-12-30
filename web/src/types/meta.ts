import type { serverMetaKeyEnum } from "db/schema";

export const SERVER_META_KEYS = [
	"last_crawled",
	"last_indexed",
	"last_missing_indexed",
	"last_misc_indexed",
	"last_ost_indexed",
	"last_upload_indexed",
	"last_misc_links_checked",
	"last_ost_links_checked",
	"last_upload_links_checked",
	"last_change_log_indexed",
	"status_announcement",
] as const satisfies readonly (typeof serverMetaKeyEnum.enumValues)[number][];

export type ServerMetaKey = (typeof SERVER_META_KEYS)[number];

export type StatusAnnouncementSeverity = "info" | "warning" | "outage";

export type StatusAnnouncement = {
	message: string;
	severity: StatusAnnouncementSeverity;
};
