import type {
	shareChannelEnum,
	SharedLinkCheckStatus,
	shareFormatKindEnum,
	shareLinkStatusEnum,
} from "db/schema";

export type ShareChannel = (typeof shareChannelEnum.enumValues)[number];

export type ShareFormatKind = (typeof shareFormatKindEnum.enumValues)[number];

export type ShareFormatFilter = "all" | ShareFormatKind;

export type ShareLinkStatus = (typeof shareLinkStatusEnum.enumValues)[number];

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
