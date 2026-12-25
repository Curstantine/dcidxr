import { m } from "@/paraglide/messages";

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

export function getSearchTypeItems(): readonly SelectOption<SearchType>[] {
	return [
		{ value: "all", label: m.grammar_search_all() },
		{ value: "circle", label: m.grammar_search_circles() },
		{ value: "release", label: m.grammar_search_releases() },
	];
}

function getMissingFormatLabels(): Record<MissingFormat, string> {
	return {
		any: m.grammar_format_any(),
		lossless: m.grammar_format_lossless(),
		log100: m.grammar_format_log100(),
		other: m.grammar_format_other(),
	};
}

export function getMissingFormatValueItems(): readonly SelectOption<MissingFormat>[] {
	return buildSelectItems(getMissingFormatLabels());
}

export function getMissingFormatItems(): readonly SelectOption<MissingFormatFilter>[] {
	return buildFilterItems(m.grammar_all_formats(), getMissingFormatLabels());
}

export function getMissingFormatLabel(format: MissingFormat): string {
	return getMissingFormatLabels()[format] ?? "";
}

function getCircleStatusLabels(): Record<CircleStatus, string> {
	return {
		complete: m.grammar_circle_complete(),
		incomplete: m.grammar_circle_incomplete(),
		missing: m.grammar_circle_missing(),
	};
}

export function getCircleStatusItems(): readonly SelectOption<CircleStatus>[] {
	return buildSelectItems(getCircleStatusLabels());
}

export function getCircleStatusLabel(status: CircleStatus): string {
	return getCircleStatusLabels()[status] ?? "";
}

export function getShareSearchTypeItems(): readonly SelectOption<ShareSearchType>[] {
	return [
		{ value: "all", label: m.grammar_search_all() },
		{ value: "artist", label: m.grammar_share_search_artist() },
		{ value: "title", label: m.grammar_share_search_title() },
		{ value: "event", label: m.grammar_share_search_event() },
	];
}

function getShareFormatLabels(): Record<ShareFormatKind, string> {
	return {
		lossless: m.grammar_format_lossless(),
		lossy: m.grammar_format_lossy(),
		other: m.grammar_format_other(),
	};
}

export function getShareFormatValueItems(): readonly SelectOption<ShareFormatKind>[] {
	return buildSelectItems(getShareFormatLabels());
}

export function getShareFormatItems(): readonly SelectOption<ShareFormatFilter>[] {
	return buildFilterItems(m.grammar_all_formats(), getShareFormatLabels());
}

export function getShareFormatLabel(format: ShareFormatKind): string {
	return getShareFormatLabels()[format] ?? "";
}

function getRequestFormatLabels(): Record<RequestFormatKind, string> {
	return {
		any: m.grammar_format_any(),
		lossless: m.grammar_format_lossless(),
		lossy: m.grammar_format_lossy(),
		other: m.grammar_format_other(),
	};
}

export function getRequestFormatValueItems(): readonly SelectOption<RequestFormatKind>[] {
	return buildSelectItems(getRequestFormatLabels());
}

export function getRequestFormatItems(): readonly SelectOption<RequestFormatFilter>[] {
	return buildFilterItems(m.grammar_all_formats(), getRequestFormatLabels());
}

export function getRequestFormatLabel(format: RequestFormatKind): string {
	return getRequestFormatLabels()[format] ?? "";
}

function getRequestStatusLabels(): Record<UploadRequestStatus, string> {
	return {
		open: m.grammar_request_open(),
		fulfilled: m.grammar_request_fulfilled(),
	};
}

export function getRequestStatusItems(): readonly SelectOption<UploadRequestStatusFilter>[] {
	return buildFilterItems(m.grammar_all_statuses(), getRequestStatusLabels());
}

export function getRequestStatusLabel(status: UploadRequestStatus): string {
	return getRequestStatusLabels()[status] ?? "";
}

export function getShareLinkStatusItems(): readonly SelectOption<ShareLinkStatusFilter>[] {
	return [
		{ value: "all", label: m.grammar_link_all() },
		{ value: "available", label: m.grammar_link_available() },
		{ value: "alive", label: m.grammar_link_alive() },
		{ value: "dead", label: m.grammar_link_dead() },
	];
}

function getChangeLogActionLabels(): Record<ChangeLogAction, string> {
	return {
		added: m.grammar_action_added(),
		retagged: m.grammar_action_retagged(),
		updated: m.grammar_action_updated(),
		changed: m.grammar_action_changed(),
		removed: m.grammar_action_removed(),
		other: m.grammar_action_other(),
	};
}

export function getChangeLogActionValueItems(): readonly SelectOption<ChangeLogAction>[] {
	return buildSelectItems(getChangeLogActionLabels());
}

export function getChangeLogActionItems(): readonly SelectOption<ChangeLogActionFilter>[] {
	return buildFilterItems(m.grammar_all_actions(), getChangeLogActionLabels());
}

export function getChangeLogActionLabel(action: ChangeLogAction): string {
	return getChangeLogActionLabels()[action] ?? "";
}

const SHARE_CHANNEL_TAGS: Record<ShareChannel, string> = {
	misc: "#misc-sharing",
	ost: "#ost-sharing",
	upload: "#upload-sharing",
};

export function getShareChannelHeading(channel: ShareChannel): string {
	switch (channel) {
		case "misc":
			return m.nav_misc();
		case "ost":
			return m.nav_ost();
		case "upload":
			return m.nav_upload();
	}
}

export function getShareChannelTag(channel: ShareChannel): string {
	return SHARE_CHANNEL_TAGS[channel];
}

export const SHARE_CHANNEL_VALUE_ITEMS: readonly SelectOption<ShareChannel>[] = [
	{ value: "upload", label: "#upload-sharing" },
	{ value: "ost", label: "#ost-sharing" },
	{ value: "misc", label: "#misc-sharing" },
];

export function getShareChannelFilterItems(): readonly SelectOption<SubmissionChannelFilter>[] {
	return [{ value: "all", label: m.grammar_all_channels() }, ...SHARE_CHANNEL_VALUE_ITEMS];
}

function getSubmissionStatusLabels(): Record<SubmissionStatus, string> {
	return {
		pending: m.grammar_submission_pending(),
		approved: m.grammar_submission_approved(),
		rejected: m.grammar_submission_rejected(),
	};
}

export function getSubmissionStatusItems(): readonly SelectOption<SubmissionStatusFilter>[] {
	return buildFilterItems(m.grammar_all_statuses(), getSubmissionStatusLabels());
}

export function getSubmissionStatusLabel(status: SubmissionStatus): string {
	return getSubmissionStatusLabels()[status] ?? "";
}

export function getServerMetaLabel(key: ServerMetaKey): string {
	switch (key) {
		case "last_crawled":
			return m.grammar_meta_last_crawled();
		case "last_indexed":
		case "last_missing_indexed":
		case "last_misc_indexed":
		case "last_ost_indexed":
		case "last_upload_indexed":
		case "last_change_log_indexed":
			return m.grammar_meta_last_indexed();
		case "last_misc_links_checked":
		case "last_ost_links_checked":
		case "last_upload_links_checked":
			return m.grammar_meta_links_checked();
		case "status_announcement":
			return m.grammar_meta_status_announcement();
	}
}

export function getStatusAnnouncementSeverityItems(): readonly SelectOption<StatusAnnouncementSeverity>[] {
	return [
		{ value: "info", label: m.grammar_severity_info() },
		{ value: "warning", label: m.grammar_severity_warning() },
		{ value: "outage", label: m.grammar_severity_outage() },
	];
}

export function getUserProviderItems(): readonly SelectOption<UserProviderFilter>[] {
	return [
		{ value: "all", label: m.grammar_all_users() },
		{ value: "credential", label: m.grammar_provider_credential() },
		{ value: "discord", label: m.grammar_provider_discord() },
	];
}

export function getSortItems(): readonly SelectOption<SortOption>[] {
	return [
		{ value: "name_asc", label: m.grammar_sort_name_asc() },
		{ value: "name_desc", label: m.grammar_sort_name_desc() },
		{ value: "created_desc", label: m.grammar_sort_created_desc() },
		{ value: "created_asc", label: m.grammar_sort_created_asc() },
		{ value: "updated_desc", label: m.grammar_sort_updated_desc() },
		{ value: "updated_asc", label: m.grammar_sort_updated_asc() },
	];
}

export function getSortItemsWithRelevance(): readonly SelectOption<EffectiveSortOption>[] {
	return [{ value: "relevance", label: m.grammar_sort_relevance() }, ...getSortItems()];
}
