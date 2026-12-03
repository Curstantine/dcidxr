import type { serverMetaKeyEnum } from "db/schema";

export type ServerMetaKey = (typeof serverMetaKeyEnum.enumValues)[number];

export type StatusAnnouncementSeverity = "info" | "warning" | "outage";

export type StatusAnnouncement = {
	message: string;
	severity: StatusAnnouncementSeverity;
};
