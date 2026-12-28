import type { CircleStatus } from "@/types/circle";
import type { ShareChannel, ShareFormatKind, ShareLinkStatus } from "@/types/sharing";

export type GlobalSearchScope = "all" | "collections" | ShareChannel;

export type GlobalSearchCircleItem = {
	id: number;
	name: string;
	status: CircleStatus;
	statusText: string;
	releaseCount: number;
	matchedReleases: string[];
};

export type GlobalSearchSharingItem = {
	id: number;
	channel: ShareChannel;
	title: string;
	artist: string | null;
	event: string | null;
	catalog: string | null;
	format: string | null;
	formatKind: ShareFormatKind;
	genre: string | null;
	linkStatus: ShareLinkStatus;
	authorName: string | null;
	createdAt: Date | string;
};

export type GlobalSearchCounts = {
	collections: number;
	upload: number;
	ost: number;
	misc: number;
};

export type GlobalSearchResult = {
	canAccessCollections: boolean;
	counts: GlobalSearchCounts;
	circles: GlobalSearchCircleItem[];
	releases: GlobalSearchSharingItem[];
};
