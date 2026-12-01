import type { CircleStatus, SearchType } from "@/types/circle";
import type { ServerMetaKey } from "@/types/meta";
import type { MissingFormat, MissingFormatFilter } from "@/types/missing";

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

export function getServerMetaLabel(key: ServerMetaKey): string {
	switch (key) {
		case "last_indexed":
		case "last_missing_indexed":
			return "Last Indexed";
		case "last_crawled":
			return "Last Crawled";
		default:
			return "";
	}
}
