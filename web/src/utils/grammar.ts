import type { ChangeLogAction, ChangeLogActionFilter } from "@/types/change-log";
import type { CircleStatus, SearchType } from "@/types/circle";
import type { ServerMetaKey, StatusAnnouncementSeverity } from "@/types/meta";
import type { MissingFormat, MissingFormatFilter } from "@/types/missing";
import type {
	RequestFormatFilter,
	RequestFormatKind,
	UploadRequestStatus,
	UploadRequestStatusFilter,
} from "@/types/requests";
import type {
	ShareChannel,
	ShareFormatFilter,
	ShareFormatKind,
	ShareLinkStatusFilter,
	ShareSearchType,
} from "@/types/sharing";
import type { EffectiveSortOption, SortOption } from "@/types/sort";
import type {
	SubmissionChannelFilter,
	SubmissionStatus,
	SubmissionStatusFilter,
} from "@/types/submissions";
import type { UserProviderFilter } from "@/types/users";

export type SelectOption<T extends string> = {
	readonly value: T;
	readonly label: string;
};

function buildSelectItems<T extends string>(labels: Record<T, string>): readonly SelectOption<T>[] {
	const entries = Object.entries(labels) as [T, string][];
	return entries.map(([value, label]) => ({ value, label }));
}

function buildFilterItems<T extends string>(
	allLabel: string,
	labels: Record<T, string>,
): readonly SelectOption<"all" | T>[] {
	return [{ value: "all", label: allLabel }, ...buildSelectItems(labels)];
}

export const SEARCH_TYPE_ITEMS: readonly SelectOption<SearchType>[] = [
	{ value: "all", label: "All" },
	{ value: "circle", label: "Circles" },
	{ value: "release", label: "Releases" },
];

const MISSING_FORMAT_LABELS: Record<MissingFormat, string> = {
	any: "Any Format",
	lossless: "Lossless",
	log100: "100% Log",
	other: "Other",
};

export const MISSING_FORMAT_VALUE_ITEMS: readonly SelectOption<MissingFormat>[] =
	buildSelectItems(MISSING_FORMAT_LABELS);

export const MISSING_FORMAT_ITEMS: readonly SelectOption<MissingFormatFilter>[] = buildFilterItems(
	"All formats",
	MISSING_FORMAT_LABELS,
);

export function getMissingFormatLabel(format: MissingFormat): string {
	return MISSING_FORMAT_LABELS[format] ?? "";
}

const CIRCLE_STATUS_LABELS: Record<CircleStatus, string> = {
	complete: "Complete",
	incomplete: "Incomplete",
	missing: "Missing",
};

export const CIRCLE_STATUS_ITEMS: readonly SelectOption<CircleStatus>[] =
	buildSelectItems(CIRCLE_STATUS_LABELS);

export function getCircleStatusLabel(status: CircleStatus): string {
	return CIRCLE_STATUS_LABELS[status] ?? "";
}

export const SHARE_SEARCH_TYPE_ITEMS: readonly SelectOption<ShareSearchType>[] = [
	{ value: "all", label: "All" },
	{ value: "artist", label: "Artist" },
	{ value: "title", label: "Title" },
	{ value: "event", label: "Event" },
];

const SHARE_FORMAT_LABELS: Record<ShareFormatKind, string> = {
	lossless: "Lossless",
	lossy: "Lossy",
	other: "Other",
};

export const SHARE_FORMAT_VALUE_ITEMS: readonly SelectOption<ShareFormatKind>[] =
	buildSelectItems(SHARE_FORMAT_LABELS);

export const SHARE_FORMAT_ITEMS: readonly SelectOption<ShareFormatFilter>[] = buildFilterItems(
	"All formats",
	SHARE_FORMAT_LABELS,
);

export function getShareFormatLabel(format: ShareFormatKind): string {
	return SHARE_FORMAT_LABELS[format] ?? "";
}

const REQUEST_FORMAT_LABELS: Record<RequestFormatKind, string> = {
	any: "Any Format",
	lossless: "Lossless",
	lossy: "Lossy",
	other: "Other",
};

export const REQUEST_FORMAT_VALUE_ITEMS: readonly SelectOption<RequestFormatKind>[] =
	buildSelectItems(REQUEST_FORMAT_LABELS);

export const REQUEST_FORMAT_ITEMS: readonly SelectOption<RequestFormatFilter>[] = buildFilterItems(
	"All formats",
	REQUEST_FORMAT_LABELS,
);

export function getRequestFormatLabel(format: RequestFormatKind): string {
	return REQUEST_FORMAT_LABELS[format] ?? "";
}

const REQUEST_STATUS_LABELS: Record<UploadRequestStatus, string> = {
	open: "Open",
	fulfilled: "Fulfilled",
};

export const REQUEST_STATUS_ITEMS: readonly SelectOption<UploadRequestStatusFilter>[] =
	buildFilterItems("All statuses", REQUEST_STATUS_LABELS);

export function getRequestStatusLabel(status: UploadRequestStatus): string {
	return REQUEST_STATUS_LABELS[status] ?? "";
}

export const SHARE_LINK_STATUS_ITEMS: readonly SelectOption<ShareLinkStatusFilter>[] = [
	{ value: "all", label: "All links" },
	{ value: "available", label: "Hide dead" },
	{ value: "alive", label: "Verified alive" },
	{ value: "dead", label: "Dead only" },
];

const CHANGE_LOG_ACTION_LABELS: Record<ChangeLogAction, string> = {
	added: "Added",
	retagged: "Re-tagged",
	updated: "Updated",
	changed: "Changed",
	removed: "Removed",
	other: "Other",
};

export const CHANGE_LOG_ACTION_VALUE_ITEMS: readonly SelectOption<ChangeLogAction>[] =
	buildSelectItems(CHANGE_LOG_ACTION_LABELS);

export const CHANGE_LOG_ACTION_ITEMS: readonly SelectOption<ChangeLogActionFilter>[] =
	buildFilterItems("All actions", CHANGE_LOG_ACTION_LABELS);

export function getChangeLogActionLabel(action: ChangeLogAction): string {
	return CHANGE_LOG_ACTION_LABELS[action] ?? "";
}

const SHARE_CHANNEL_INFO: Record<ShareChannel, { heading: string; tag: string }> = {
	misc: { heading: "Misc", tag: "#misc-sharing" },
	ost: { heading: "OST", tag: "#ost-sharing" },
	upload: { heading: "Upload", tag: "#upload-sharing" },
};

export function getShareChannelHeading(channel: ShareChannel): string {
	return SHARE_CHANNEL_INFO[channel].heading;
}

export function getShareChannelTag(channel: ShareChannel): string {
	return SHARE_CHANNEL_INFO[channel].tag;
}

export const SHARE_CHANNEL_VALUE_ITEMS: readonly SelectOption<ShareChannel>[] = [
	{ value: "upload", label: "#upload-sharing" },
	{ value: "ost", label: "#ost-sharing" },
	{ value: "misc", label: "#misc-sharing" },
];

export const SHARE_CHANNEL_FILTER_ITEMS: readonly SelectOption<SubmissionChannelFilter>[] = [
	{ value: "all", label: "All channels" },
	...SHARE_CHANNEL_VALUE_ITEMS,
];

const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
	pending: "Pending",
	approved: "Approved",
	rejected: "Rejected",
};

export const SUBMISSION_STATUS_ITEMS: readonly SelectOption<SubmissionStatusFilter>[] =
	buildFilterItems("All statuses", SUBMISSION_STATUS_LABELS);

export function getSubmissionStatusLabel(status: SubmissionStatus): string {
	return SUBMISSION_STATUS_LABELS[status] ?? "";
}

const SERVER_META_LABELS: Record<ServerMetaKey, string> = {
	last_crawled: "Last Crawled",
	last_indexed: "Last Indexed",
	last_missing_indexed: "Last Indexed",
	last_misc_indexed: "Last Indexed",
	last_ost_indexed: "Last Indexed",
	last_upload_indexed: "Last Indexed",
	last_misc_links_checked: "Links Checked",
	last_ost_links_checked: "Links Checked",
	last_upload_links_checked: "Links Checked",
	last_change_log_indexed: "Last Indexed",
	status_announcement: "Status Announcement",
};

export function getServerMetaLabel(key: ServerMetaKey): string {
	return SERVER_META_LABELS[key] ?? "";
}

export const STATUS_ANNOUNCEMENT_SEVERITY_ITEMS: readonly SelectOption<StatusAnnouncementSeverity>[] =
	[
		{ value: "info", label: "Info" },
		{ value: "warning", label: "Warning" },
		{ value: "outage", label: "Outage" },
	];

export const USER_PROVIDER_ITEMS: readonly SelectOption<UserProviderFilter>[] = [
	{ value: "all", label: "All users" },
	{ value: "credential", label: "Email" },
	{ value: "discord", label: "Discord" },
];

export const SORT_ITEMS: readonly SelectOption<SortOption>[] = [
	{ value: "name_asc", label: "Name (A–Z)" },
	{ value: "name_desc", label: "Name (Z–A)" },
	{ value: "created_desc", label: "Added (Newest)" },
	{ value: "created_asc", label: "Added (Oldest)" },
	{ value: "updated_desc", label: "Updated (Newest)" },
	{ value: "updated_asc", label: "Updated (Oldest)" },
];

export const SORT_ITEMS_WITH_RELEVANCE: readonly SelectOption<EffectiveSortOption>[] = [
	{ value: "relevance", label: "Relevance" },
	...SORT_ITEMS,
];
