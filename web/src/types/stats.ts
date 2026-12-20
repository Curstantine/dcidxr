import type { ChangeLogAction } from "@/types/change-log";
import type { CircleStatus } from "@/types/circle";
import type { MissingFormat } from "@/types/missing";
import type { ShareChannel, ShareFormatKind, ShareLinkStatus } from "@/types/sharing";

export type StatsTimeframe = "all" | "12m" | "30d";
export type StatsChannelFilter = "all" | ShareChannel;

export type UploaderLeaderboardEntry = {
	name: string;
	total: number;
	upload: number;
	ost: number;
	misc: number;
	losslessCount: number;
	sharePct: number;
	lastUploadAt: string;
};

export type LeaderboardSlice = {
	entries: UploaderLeaderboardEntry[];
	attributedTotal: number;
	uniqueUploaders: number;
	anonymousTotal: number;
};

export type MonthlySharingPoint = {
	month: string;
	upload: number;
	ost: number;
	misc: number;
};

export type ChannelSharingStats = {
	channel: ShareChannel;
	total: number;
	withCovers: number;
	formats: Record<ShareFormatKind, number>;
	linkStatuses: Record<ShareLinkStatus, number>;
	sources: {
		discord: number;
		web: number;
	};
};

export type HostStatsEntry = {
	host: string;
	totalLinks: number;
	aliveLinks: number;
	deadLinks: number;
};

export type EventStatsEntry = {
	event: string;
	count: number;
};

export type TopCircleEntry = {
	id: number;
	name: string;
	status: CircleStatus;
	releaseCount: number;
	trackCount: number;
};

export type ChangelogMonthlyPoint = {
	month: string;
	count: number;
};

export type StatsOverview = {
	version: 1;
	computedAt: string;
	summary: {
		totalSharedReleases: number;
		uniqueUploaders: number;
		anonymousSharedReleases: number;
		totalCircles: number;
		totalCollectionReleases: number;
		totalCollectionTracks: number;
		totalMissingDiscographies: number;
		totalMissingReleases: number;
		openUploadRequests: number;
		fulfilledUploadRequests: number;
		totalChangeLogs: number;
		submissionsApproved: number;
		submissionsPending: number;
		submissionsRejected: number;
	};
	leaderboards: Record<StatsTimeframe, Record<StatsChannelFilter, LeaderboardSlice>>;
	monthlySharing: MonthlySharingPoint[];
	sharingByChannel: Record<ShareChannel, ChannelSharingStats>;
	topHosts: HostStatsEntry[];
	topEvents: EventStatsEntry[];
	collections: {
		byStatus: Record<CircleStatus, number>;
		avgReleasesPerCircle: number;
		avgTracksPerRelease: number;
		topCircles: TopCircleEntry[];
	};
	missingByFormat: Record<MissingFormat, number>;
	changelog: {
		byAction: Record<ChangeLogAction, number>;
		monthlyTrend: ChangelogMonthlyPoint[];
	};
};
