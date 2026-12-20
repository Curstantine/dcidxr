import { createServerOnlyFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";

import type { ChangeLogAction } from "@/types/change-log";
import type { CircleStatus } from "@/types/circle";
import type { MissingFormat } from "@/types/missing";
import type { ShareChannel, ShareFormatKind, ShareLinkStatus } from "@/types/sharing";
import type {
	ChangelogMonthlyPoint,
	ChannelSharingStats,
	LeaderboardSlice,
	MonthlySharingPoint,
	StatsChannelFilter,
	StatsOverview,
	StatsTimeframe,
	UploaderLeaderboardEntry,
} from "@/types/stats";

import { db } from "@/db";

const LEADERBOARD_LIMIT = 25;
const TIMEFRAMES: readonly StatsTimeframe[] = ["all", "12m", "30d"];
const CHANNEL_FILTERS: readonly StatsChannelFilter[] = ["all", "upload", "ost", "misc"];
const CHANNELS: readonly ShareChannel[] = ["upload", "ost", "misc"];

type SharingBreakdownRow = {
	channel: ShareChannel;
	format_kind: ShareFormatKind;
	link_status: ShareLinkStatus;
	source: "discord" | "web";
	total: string;
	with_covers: string;
	anonymous_count: string;
};

type LeaderboardRow = {
	timeframe: StatsTimeframe;
	channel_filter: StatsChannelFilter;
	name: string;
	total: string;
	upload_count: string;
	ost_count: string;
	misc_count: string;
	lossless_count: string;
	last_upload_at: string;
};

type LeaderboardMetaRow = {
	timeframe: StatsTimeframe;
	channel_filter: StatsChannelFilter;
	attributed_total: string;
	unique_uploaders: string;
	anonymous_total: string;
};

type MonthlySharingRow = {
	month: string;
	channel: ShareChannel;
	total: string;
};

type HostRow = {
	host: string;
	total_links: string;
	alive_links: string;
	dead_links: string;
};

type EventRow = {
	event: string;
	total: string;
};

type CircleStatusRow = {
	status: CircleStatus;
	total: string;
};

type CollectionTotalsRow = {
	total_circles: string;
	total_releases: string;
	total_tracks: string;
	total_missing_discographies: string;
	total_missing_releases: string;
};

type TopCircleRow = {
	id: number;
	name: string;
	status: CircleStatus;
	release_count: string;
	track_count: string;
};

type MissingFormatRow = {
	format: MissingFormat;
	total: string;
};

type ChangeLogActionRow = {
	action: ChangeLogAction;
	total: string;
};

type ChangeLogMonthlyRow = {
	month: string;
	total: string;
};

type StatusCountRow = {
	status: string;
	total: string;
};

function toInt(value: string | number | null | undefined): number {
	const parsed = Number(value ?? 0);
	return Number.isFinite(parsed) ? parsed : 0;
}

function emptyChannelStats(channel: ShareChannel): ChannelSharingStats {
	return {
		channel,
		total: 0,
		withCovers: 0,
		formats: { lossless: 0, lossy: 0, other: 0 },
		linkStatuses: { unchecked: 0, alive: 0, partial: 0, dead: 0, unknown: 0 },
		sources: { discord: 0, web: 0 },
	};
}

function emptyLeaderboardSlice(): LeaderboardSlice {
	return {
		entries: [],
		attributedTotal: 0,
		uniqueUploaders: 0,
		anonymousTotal: 0,
	};
}

function formatUtcMonth(date: Date): string {
	const year = date.getUTCFullYear();
	const month = String(date.getUTCMonth() + 1).padStart(2, "0");
	return `${year}-${month}`;
}

function fillMonthlySharingGaps(rows: MonthlySharingRow[]): MonthlySharingPoint[] {
	if (rows.length === 0) return [];

	const byMonth = new Map<string, MonthlySharingPoint>();
	let minMonth = rows[0].month;
	let maxMonth = rows[0].month;

	for (const row of rows) {
		if (row.month < minMonth) minMonth = row.month;
		if (row.month > maxMonth) maxMonth = row.month;
		let entry = byMonth.get(row.month);
		if (!entry) {
			entry = { month: row.month, upload: 0, ost: 0, misc: 0 };
			byMonth.set(row.month, entry);
		}
		entry[row.channel] += toInt(row.total);
	}

	const [minYear, minMon] = minMonth.split("-").map(Number);
	const [maxYear, maxMon] = maxMonth.split("-").map(Number);
	const cursor = new Date(Date.UTC(minYear, minMon - 1, 1));
	const end = new Date(Date.UTC(maxYear, maxMon - 1, 1));
	const result: MonthlySharingPoint[] = [];

	while (cursor <= end) {
		const key = formatUtcMonth(cursor);
		result.push(byMonth.get(key) ?? { month: key, upload: 0, ost: 0, misc: 0 });
		cursor.setUTCMonth(cursor.getUTCMonth() + 1);
	}

	return result;
}

function fillLast12Months(rows: ChangeLogMonthlyRow[], now: Date): ChangelogMonthlyPoint[] {
	const byMonth = new Map<string, number>();
	for (const row of rows) {
		byMonth.set(row.month, toInt(row.total));
	}

	const points: ChangelogMonthlyPoint[] = [];
	const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
	for (let i = 0; i < 12; i++) {
		const key = formatUtcMonth(cursor);
		points.push({ month: key, count: byMonth.get(key) ?? 0 });
		cursor.setUTCMonth(cursor.getUTCMonth() + 1);
	}
	return points;
}

export const computeStatsOverview = createServerOnlyFn(async (): Promise<StatsOverview> => {
	const now = new Date();
	const twelveMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));

	const [
		sharingBreakdownRes,
		leaderboardRes,
		monthlySharingRes,
		hostsAndEventsRes,
		collectionsAndMissingRes,
		communityRes,
	] = await Promise.all([
		// 1. Sharing breakdown by channel, format, link status, source
		db.execute<SharingBreakdownRow>(sql`
			SELECT
				channel::text AS channel,
				format_kind::text AS format_kind,
				link_status::text AS link_status,
				source::text AS source,
				COUNT(*)::text AS total,
				COUNT(*) FILTER (WHERE array_length(images, 1) > 0)::text AS with_covers,
				COUNT(*) FILTER (
					WHERE author_name IS NULL
						OR btrim(author_name) = ''
						OR lower(btrim(author_name)) = 'anonymous'
				)::text AS anonymous_count
			FROM shared_release
			GROUP BY channel, format_kind, link_status, source
		`),

		// 2. Uploader leaderboards (all 3 timeframes x 4 channel views) + exact totals
		Promise.all([
			db.execute<LeaderboardRow>(sql`
				WITH named AS (
					SELECT
						lower(btrim(author_name)) AS author_key,
						btrim(author_name) AS raw_name,
						channel::text AS channel,
						format_kind::text AS format_kind,
						created_at
					FROM shared_release
					WHERE author_name IS NOT NULL
						AND btrim(author_name) <> ''
						AND lower(btrim(author_name)) <> 'anonymous'
				),
				agg AS (
					SELECT
						t.timeframe,
						c.channel_filter,
						n.author_key,
						mode() WITHIN GROUP (ORDER BY n.raw_name) AS display_name,
						COUNT(*)::bigint AS total,
						COUNT(*) FILTER (WHERE n.channel = 'upload')::bigint AS upload_count,
						COUNT(*) FILTER (WHERE n.channel = 'ost')::bigint AS ost_count,
						COUNT(*) FILTER (WHERE n.channel = 'misc')::bigint AS misc_count,
						COUNT(*) FILTER (WHERE n.format_kind = 'lossless')::bigint AS lossless_count,
						MAX(n.created_at) AS last_upload_at
					FROM named n
					CROSS JOIN (VALUES ('all'), ('12m'), ('30d')) AS t(timeframe)
					CROSS JOIN (VALUES ('all'), ('upload'), ('ost'), ('misc')) AS c(channel_filter)
					WHERE (
						t.timeframe = 'all'
						OR (t.timeframe = '12m' AND n.created_at >= NOW() - INTERVAL '365 days')
						OR (t.timeframe = '30d' AND n.created_at >= NOW() - INTERVAL '30 days')
					)
					AND (
						c.channel_filter = 'all'
						OR n.channel = c.channel_filter
					)
					GROUP BY t.timeframe, c.channel_filter, n.author_key
				),
				ranked AS (
					SELECT
						*,
						ROW_NUMBER() OVER (
							PARTITION BY timeframe, channel_filter
							ORDER BY total DESC, last_upload_at DESC, lower(display_name) ASC
						) AS rn
					FROM agg
				)
				SELECT
					timeframe,
					channel_filter,
					display_name AS name,
					total::text AS total,
					upload_count::text AS upload_count,
					ost_count::text AS ost_count,
					misc_count::text AS misc_count,
					lossless_count::text AS lossless_count,
					to_char(last_upload_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_upload_at
				FROM ranked
				WHERE rn <= ${LEADERBOARD_LIMIT}
				ORDER BY timeframe, channel_filter, rn
			`),
			db.execute<LeaderboardMetaRow>(sql`
				SELECT
					t.timeframe,
					c.channel_filter,
					COUNT(*) FILTER (
						WHERE r.author_name IS NOT NULL
							AND btrim(r.author_name) <> ''
							AND lower(btrim(r.author_name)) <> 'anonymous'
					)::text AS attributed_total,
					COUNT(DISTINCT lower(btrim(r.author_name))) FILTER (
						WHERE r.author_name IS NOT NULL
							AND btrim(r.author_name) <> ''
							AND lower(btrim(r.author_name)) <> 'anonymous'
					)::text AS unique_uploaders,
					COUNT(*) FILTER (
						WHERE r.author_name IS NULL
							OR btrim(r.author_name) = ''
							OR lower(btrim(r.author_name)) = 'anonymous'
					)::text AS anonymous_total
				FROM shared_release r
				CROSS JOIN (VALUES ('all'), ('12m'), ('30d')) AS t(timeframe)
				CROSS JOIN (VALUES ('all'), ('upload'), ('ost'), ('misc')) AS c(channel_filter)
				WHERE (
					t.timeframe = 'all'
					OR (t.timeframe = '12m' AND r.created_at >= NOW() - INTERVAL '365 days')
					OR (t.timeframe = '30d' AND r.created_at >= NOW() - INTERVAL '30 days')
				)
				AND (
					c.channel_filter = 'all'
					OR r.channel::text = c.channel_filter
				)
				GROUP BY t.timeframe, c.channel_filter
			`),
		]),

		// 3. Monthly sharing timeline
		db.execute<MonthlySharingRow>(sql`
			SELECT
				to_char(date_trunc('month', created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
				channel::text AS channel,
				COUNT(*)::text AS total
			FROM shared_release
			GROUP BY month, channel
			ORDER BY month ASC, channel ASC
		`),

		// 4. Top download hosts & top events
		Promise.all([
			db.execute<HostRow>(sql`
				SELECT
					lower(regexp_replace(btrim(COALESCE(elem->>'host', '')), '^www\.', '')) AS host,
					COUNT(*)::text AS total_links,
					COUNT(*) FILTER (WHERE elem->>'status' = 'alive')::text AS alive_links,
					COUNT(*) FILTER (WHERE elem->>'status' = 'dead')::text AS dead_links
				FROM shared_release,
					jsonb_array_elements(download_links) AS elem
				WHERE btrim(COALESCE(elem->>'host', '')) <> ''
				GROUP BY host
				ORDER BY COUNT(*) DESC, host ASC
				LIMIT 10
			`),
			db.execute<EventRow>(sql`
				SELECT
					mode() WITHIN GROUP (ORDER BY btrim(event)) AS event,
					COUNT(*)::text AS total
				FROM shared_release
				WHERE event IS NOT NULL AND btrim(event) <> ''
				GROUP BY lower(btrim(event))
				ORDER BY COUNT(*) DESC, lower(btrim(event)) ASC
				LIMIT 10
			`),
		]),

		// 5. Collections & Missing
		Promise.all([
			db.execute<CircleStatusRow>(sql`
				SELECT status::text AS status, COUNT(*)::text AS total
				FROM collection_circle
				GROUP BY status
			`),
			db.execute<CollectionTotalsRow>(sql`
				SELECT
					(SELECT COUNT(*)::text FROM collection_circle) AS total_circles,
					(SELECT COUNT(*)::text FROM collection_release) AS total_releases,
					(SELECT COUNT(*)::text FROM collection_track) AS total_tracks,
					(SELECT COUNT(*)::text FROM missing_discography) AS total_missing_discographies,
					(SELECT COUNT(*)::text FROM missing_release) AS total_missing_releases
			`),
			db.execute<TopCircleRow>(sql`
				WITH rel_counts AS (
					SELECT circle_id, COUNT(*)::bigint AS release_count
					FROM collection_release
					GROUP BY circle_id
				),
				track_counts AS (
					SELECT circle_id, COUNT(*)::bigint AS track_count
					FROM collection_track
					GROUP BY circle_id
				)
				SELECT
					c.id,
					c.name,
					c.status::text AS status,
					COALESCE(rc.release_count, 0)::text AS release_count,
					COALESCE(tc.track_count, 0)::text AS track_count
				FROM collection_circle c
				LEFT JOIN rel_counts rc ON rc.circle_id = c.id
				LEFT JOIN track_counts tc ON tc.circle_id = c.id
				ORDER BY COALESCE(rc.release_count, 0) DESC, COALESCE(tc.track_count, 0) DESC, lower(c.name) ASC
				LIMIT 10
			`),
			db.execute<MissingFormatRow>(sql`
				SELECT format::text AS format, COUNT(*)::text AS total
				FROM missing_release
				GROUP BY format
			`),
		]),

		// 6. Changelog, Upload Requests & Submissions
		Promise.all([
			db.execute<ChangeLogActionRow>(sql`
				SELECT action::text AS action, COUNT(*)::text AS total
				FROM change_log
				GROUP BY action
			`),
			db.execute<ChangeLogMonthlyRow>(sql`
				SELECT
					to_char(date_trunc('month', created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
					COUNT(*)::text AS total
				FROM change_log
				WHERE created_at >= ${twelveMonthsAgo.toISOString()}::timestamptz
				GROUP BY month
				ORDER BY month ASC
			`),
			db.execute<StatusCountRow>(sql`
				SELECT status::text AS status, COUNT(*)::text AS total
				FROM upload_request
				GROUP BY status
			`),
			db.execute<StatusCountRow>(sql`
				SELECT status::text AS status, COUNT(*)::text AS total
				FROM shared_release_submission
				GROUP BY status
			`),
		]),
	]);

	// Aggregate sharing breakdowns
	const sharingByChannel: Record<ShareChannel, ChannelSharingStats> = {
		upload: emptyChannelStats("upload"),
		ost: emptyChannelStats("ost"),
		misc: emptyChannelStats("misc"),
	};

	let totalSharedReleases = 0;
	let anonymousSharedReleases = 0;

	for (const row of sharingBreakdownRes.rows) {
		const ch = sharingByChannel[row.channel];
		if (!ch) continue;
		const total = toInt(row.total);
		const withCovers = toInt(row.with_covers);
		const anon = toInt(row.anonymous_count);

		totalSharedReleases += total;
		anonymousSharedReleases += anon;

		ch.total += total;
		ch.withCovers += withCovers;
		ch.formats[row.format_kind] = (ch.formats[row.format_kind] ?? 0) + total;
		ch.linkStatuses[row.link_status] = (ch.linkStatuses[row.link_status] ?? 0) + total;
		ch.sources[row.source] = (ch.sources[row.source] ?? 0) + total;
	}

	// Build leaderboards map
	const [leaderboardRowsRes, leaderboardMetaRes] = leaderboardRes;
	const leaderboards = {} as Record<StatsTimeframe, Record<StatsChannelFilter, LeaderboardSlice>>;
	for (const tf of TIMEFRAMES) {
		leaderboards[tf] = {} as Record<StatsChannelFilter, LeaderboardSlice>;
		for (const cf of CHANNEL_FILTERS) {
			leaderboards[tf][cf] = emptyLeaderboardSlice();
		}
	}

	for (const row of leaderboardMetaRes.rows) {
		const slice = leaderboards[row.timeframe]?.[row.channel_filter];
		if (!slice) continue;
		slice.attributedTotal = toInt(row.attributed_total);
		slice.uniqueUploaders = toInt(row.unique_uploaders);
		slice.anonymousTotal = toInt(row.anonymous_total);
	}

	for (const row of leaderboardRowsRes.rows) {
		const slice = leaderboards[row.timeframe]?.[row.channel_filter];
		if (!slice) continue;
		const total = toInt(row.total);
		const denom = slice.attributedTotal > 0 ? slice.attributedTotal : 1;
		const entry: UploaderLeaderboardEntry = {
			name: row.name,
			total,
			upload: toInt(row.upload_count),
			ost: toInt(row.ost_count),
			misc: toInt(row.misc_count),
			losslessCount: toInt(row.lossless_count),
			sharePct: Math.round((total / denom) * 1000) / 10,
			lastUploadAt: row.last_upload_at,
		};
		slice.entries.push(entry);
	}

	// Hosts & Events
	const [hostsRes, eventsRes] = hostsAndEventsRes;
	const topHosts = hostsRes.rows.map((row) => ({
		host: row.host,
		totalLinks: toInt(row.total_links),
		aliveLinks: toInt(row.alive_links),
		deadLinks: toInt(row.dead_links),
	}));
	const topEvents = eventsRes.rows.map((row) => ({
		event: row.event,
		count: toInt(row.total),
	}));

	// Collections & Missing
	const [circleStatusRes, collectionTotalsRes, topCirclesRes, missingFormatRes] =
		collectionsAndMissingRes;
	const totals = collectionTotalsRes.rows[0];
	const totalCircles = toInt(totals?.total_circles);
	const totalCollectionReleases = toInt(totals?.total_releases);
	const totalCollectionTracks = toInt(totals?.total_tracks);
	const totalMissingDiscographies = toInt(totals?.total_missing_discographies);
	const totalMissingReleases = toInt(totals?.total_missing_releases);

	const byStatus: Record<CircleStatus, number> = {
		complete: 0,
		incomplete: 0,
		missing: 0,
	};
	for (const row of circleStatusRes.rows) {
		if (row.status in byStatus) {
			byStatus[row.status] = toInt(row.total);
		}
	}

	const missingByFormat: Record<MissingFormat, number> = {
		any: 0,
		lossless: 0,
		log100: 0,
		other: 0,
	};
	for (const row of missingFormatRes.rows) {
		if (row.format in missingByFormat) {
			missingByFormat[row.format] = toInt(row.total);
		}
	}

	const topCircles = topCirclesRes.rows.map((row) => ({
		id: row.id,
		name: row.name,
		status: row.status,
		releaseCount: toInt(row.release_count),
		trackCount: toInt(row.track_count),
	}));

	// Changelog, Requests, Submissions
	const [changeLogActionRes, changeLogMonthlyRes, requestStatusRes, submissionStatusRes] =
		communityRes;

	const byAction: Record<ChangeLogAction, number> = {
		added: 0,
		retagged: 0,
		updated: 0,
		changed: 0,
		removed: 0,
		other: 0,
	};
	let totalChangeLogs = 0;
	for (const row of changeLogActionRes.rows) {
		const count = toInt(row.total);
		totalChangeLogs += count;
		if (row.action in byAction) {
			byAction[row.action] = count;
		}
	}

	let openUploadRequests = 0;
	let fulfilledUploadRequests = 0;
	for (const row of requestStatusRes.rows) {
		if (row.status === "open") openUploadRequests = toInt(row.total);
		if (row.status === "fulfilled") fulfilledUploadRequests = toInt(row.total);
	}

	let submissionsApproved = 0;
	let submissionsPending = 0;
	let submissionsRejected = 0;
	for (const row of submissionStatusRes.rows) {
		if (row.status === "approved") submissionsApproved = toInt(row.total);
		if (row.status === "pending") submissionsPending = toInt(row.total);
		if (row.status === "rejected") submissionsRejected = toInt(row.total);
	}

	// Ensure every channel key exists and keep unused constant lint clean
	for (const ch of CHANNELS) {
		sharingByChannel[ch] ??= emptyChannelStats(ch);
	}

	return {
		version: 1,
		computedAt: now.toISOString(),
		summary: {
			totalSharedReleases,
			uniqueUploaders: leaderboards.all.all.uniqueUploaders,
			anonymousSharedReleases,
			totalCircles,
			totalCollectionReleases,
			totalCollectionTracks,
			totalMissingDiscographies,
			totalMissingReleases,
			openUploadRequests,
			fulfilledUploadRequests,
			totalChangeLogs,
			submissionsApproved,
			submissionsPending,
			submissionsRejected,
		},
		leaderboards,
		monthlySharing: fillMonthlySharingGaps(monthlySharingRes.rows),
		sharingByChannel,
		topHosts,
		topEvents,
		collections: {
			byStatus,
			avgReleasesPerCircle:
				totalCircles > 0
					? Math.round((totalCollectionReleases / totalCircles) * 10) / 10
					: 0,
			avgTracksPerRelease:
				totalCollectionReleases > 0
					? Math.round((totalCollectionTracks / totalCollectionReleases) * 10) / 10
					: 0,
			topCircles,
		},
		missingByFormat,
		changelog: {
			byAction,
			monthlyTrend: fillLast12Months(changeLogMonthlyRes.rows, now),
		},
	};
});
