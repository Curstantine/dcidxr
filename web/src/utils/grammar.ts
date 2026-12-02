import type {
	ChangeLogAction,
	ChangeLogActionFilter,
	ChangeLogSearchType,
} from "@/types/change-log";
import type { CircleStatus, SearchType } from "@/types/circle";
import type { ServerMetaKey } from "@/types/meta";
import type { MissingFormat, MissingFormatFilter } from "@/types/missing";
import type {
	ShareChannel,
	ShareFormatFilter,
	ShareFormatKind,
	ShareSearchType,
} from "@/types/sharing";

export const SEARCH_TYPE_ITEMS: readonly {
	value: SearchType;
	label: string;
}[] = [
	{ value: "all", label: "All" },
	{ value: "circle", label: "Circles" },
	{ value: "release", label: "Releases" },
];

export const MISSING_FORMAT_ITEMS: readonly {
	value: MissingFormatFilter;
	label: string;
}[] = [
	{ value: "all", label: "All formats" },
	{ value: "any", label: "Any Format" },
	{ value: "lossless", label: "Lossless" },
	{ value: "log100", label: "100% Log" },
	{ value: "other", label: "Other" },
];

export function getMissingFormatLabel(format: MissingFormat): string {
	switch (format) {
		case "any":
			return "Any Format";
		case "lossless":
			return "Lossless";
		case "log100":
			return "100% Log";
		case "other":
			return "Other";
		default:
			return "";
	}
}

export function getCircleStatusLabel(status: CircleStatus): string {
	switch (status) {
		case "complete":
			return "Complete";
		case "incomplete":
			return "Incomplete";
		case "missing":
			return "Missing";
		default:
			return "";
	}
}

export const SHARE_SEARCH_TYPE_ITEMS: readonly {
	value: ShareSearchType;
	label: string;
}[] = [
	{ value: "all", label: "All" },
	{ value: "artist", label: "Artist" },
	{ value: "title", label: "Title" },
	{ value: "event", label: "Event" },
];

export const SHARE_FORMAT_ITEMS: readonly {
	value: ShareFormatFilter;
	label: string;
}[] = [
	{ value: "all", label: "All formats" },
	{ value: "lossless", label: "Lossless" },
	{ value: "lossy", label: "Lossy" },
	{ value: "other", label: "Other" },
];

export const CHANGE_LOG_SEARCH_TYPE_ITEMS: readonly {
	value: ChangeLogSearchType;
	label: string;
}[] = [
	{ value: "all", label: "All" },
	{ value: "circle", label: "Circles" },
	{ value: "release", label: "Releases" },
];

export const CHANGE_LOG_ACTION_ITEMS: readonly {
	value: ChangeLogActionFilter;
	label: string;
}[] = [
	{ value: "all", label: "All actions" },
	{ value: "added", label: "Added" },
	{ value: "retagged", label: "Re-tagged" },
	{ value: "updated", label: "Updated" },
	{ value: "changed", label: "Changed" },
	{ value: "removed", label: "Removed" },
	{ value: "other", label: "Other" },
];

export function getShareFormatLabel(format: ShareFormatKind): string {
	switch (format) {
		case "lossless":
			return "Lossless";
		case "lossy":
			return "Lossy";
		case "other":
			return "Other";
		default:
			return "";
	}
}

export function getChangeLogActionLabel(action: ChangeLogAction): string {
	switch (action) {
		case "added":
			return "Added";
		case "retagged":
			return "Re-tagged";
		case "updated":
			return "Updated";
		case "changed":
			return "Changed";
		case "removed":
			return "Removed";
		case "other":
			return "Other";
		default:
			return "";
	}
}

export function getShareChannelHeading(channel: ShareChannel): string {
	switch (channel) {
		case "misc":
			return "Misc";
		case "ost":
			return "OST";
		case "upload":
			return "Upload";
	}
}

export function getShareChannelTag(channel: ShareChannel): string {
	switch (channel) {
		case "misc":
			return "#misc-sharing";
		case "ost":
			return "#ost-sharing";
		case "upload":
			return "#upload-sharing";
	}
}

export function getServerMetaLabel(key: ServerMetaKey): string {
	switch (key) {
		case "last_indexed":
		case "last_missing_indexed":
		case "last_misc_indexed":
		case "last_ost_indexed":
		case "last_upload_indexed":
		case "last_change_log_indexed":
			return "Last Indexed";
		case "last_crawled":
			return "Last Crawled";
		default:
			return "";
	}
}
