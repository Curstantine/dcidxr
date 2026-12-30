import type {
	shareChannelEnum,
	SharedLinkCheckStatus,
	shareFormatKindEnum,
	shareLinkStatusEnum,
} from "db/schema";

export const SHARE_CHANNELS = [
	"misc",
	"ost",
	"upload",
] as const satisfies readonly (typeof shareChannelEnum.enumValues)[number][];

export type ShareChannel = (typeof SHARE_CHANNELS)[number];

export const SHARE_FORMAT_KINDS = [
	"lossless",
	"lossy",
	"other",
] as const satisfies readonly (typeof shareFormatKindEnum.enumValues)[number][];

export type ShareFormatKind = (typeof SHARE_FORMAT_KINDS)[number];

export type ShareFormatFilter = "all" | ShareFormatKind;

export const SHARE_LINK_STATUSES = [
	"unchecked",
	"alive",
	"partial",
	"dead",
	"unknown",
] as const satisfies readonly (typeof shareLinkStatusEnum.enumValues)[number][];

export type ShareLinkStatus = (typeof SHARE_LINK_STATUSES)[number];

export type ShareLinkStatusFilter = "all" | "available" | "alive" | "dead";

export type { SharedLinkCheckStatus };

export type ShareSearchType = "all" | "artist" | "title" | "event";

export type ShareLayout = "list" | "grid";

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/avif",
]);

export const ALLOWED_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES_PER_RELEASE = 10;
