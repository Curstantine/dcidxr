import { noop, useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { PageShell } from "@/components/page-shell";
import { ResultsFallback } from "@/components/results-list";
import { MonthlyActivityChart } from "@/components/stats/activity-chart";
import {
	MiniSparkline,
	SegmentedBar,
	type SegmentItem,
	TopCirclesList,
	TopEventsList,
	TopHostsList,
} from "@/components/stats/breakdown-charts";
import { type KpiItem, KpiStrip, StatsCard } from "@/components/stats/stat-cards";
import { UploaderLeaderboard } from "@/components/stats/uploader-leaderboard";
import { toast } from "@/components/toast";

import { refreshStatsOverview, statsOverviewQueryOptions } from "@/queries/stats";

import { formatDateDisplay } from "@/utils/date";
import { formatNumber } from "@/utils/format";

import type { StatsOverview } from "@/types/stats";

const NUMBER_FORMAT = { format: formatNumber };

export const Route = createFileRoute("/stats")({
	head: () => ({
		meta: [{ title: m.meta_title_stats() }],
	}),
	loader: async ({ context }) => {
		return context.queryClient.query(statsOverviewQueryOptions()).catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections } = Route.useRouteContext();

	return (
		<PageShell
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.stats_title()}
			skipTo="#stats-content"
			skipLabel={m.nav_skip_stats()}
			footer={<StatsFooter isAdmin={isAdmin} />}
		>
			<Suspense fallback={<ResultsFallback />}>
				<StatsContent canAccessCollections={canAccessCollections} />
			</Suspense>
		</PageShell>
	);
}

function StatsFooter({ isAdmin }: { isAdmin: boolean }) {
	const queryClient = useQueryClient();
	const { data } = useSuspenseQuery(statsOverviewQueryOptions());
	const updated = formatDateDisplay(data.computedAt);

	const refreshMutation = useMutation({
		mutationFn: () => refreshStatsOverview(),
		onSuccess: (next) => {
			queryClient.setQueryData(statsOverviewQueryOptions().queryKey, next);
			toast.add({
				title: m.stats_refreshed_title(),
				description: m.stats_refreshed_description(),
				type: "success",
			});
		},
		onError: (error) => {
			toast.add({
				title: m.stats_refresh_error_title(),
				description: error instanceof Error ? error.message : m.common_try_again_shortly(),
				type: "error",
			});
		},
	});

	return (
		<section className="flex flex-col gap-0.5">
			<h2 className="text-foreground">{m.stats_snapshot()}</h2>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<span>
					{m.common_updated()}:{" "}
					{updated.iso ? (
						<time dateTime={updated.iso} title={updated.iso}>
							{updated.label}
						</time>
					) : (
						data.computedAt
					)}
				</span>
				{isAdmin ? (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={refreshMutation.isPending}
						onClick={() => refreshMutation.mutate()}
						className="h-5 gap-1 px-1.5 text-[0.7rem] text-muted-foreground hover:text-foreground"
					>
						<span
							className={
								refreshMutation.isPending
									? "iconify size-3 animate-spin lucide--loader-2"
									: "iconify size-3 lucide--refresh-cw"
							}
							aria-hidden="true"
						/>
						<span>
							{refreshMutation.isPending ? m.common_refreshing() : m.common_refresh()}
						</span>
					</Button>
				) : null}
			</div>
		</section>
	);
}

function buildSharingRollups(data: StatsOverview) {
	const channels = [
		data.sharingByChannel.upload,
		data.sharingByChannel.ost,
		data.sharingByChannel.misc,
	];

	const channelSegments: SegmentItem[] = [
		{
			key: "upload",
			label: "#upload-sharing",
			value: data.sharingByChannel.upload.total,
			colorVar: "var(--chart-1)",
		},
		{
			key: "ost",
			label: "#ost-sharing",
			value: data.sharingByChannel.ost.total,
			colorVar: "var(--chart-2)",
		},
		{
			key: "misc",
			label: "#misc-sharing",
			value: data.sharingByChannel.misc.total,
			colorVar: "var(--chart-3)",
		},
	];

	const formatSegments: SegmentItem[] = [
		{
			key: "lossless",
			label: m.grammar_format_lossless(),
			value: channels.reduce((s, c) => s + c.formats.lossless, 0),
			colorVar: "var(--chart-3)",
		},
		{
			key: "lossy",
			label: m.grammar_format_lossy(),
			value: channels.reduce((s, c) => s + c.formats.lossy, 0),
			colorVar: "var(--chart-4)",
		},
		{
			key: "other",
			label: m.grammar_format_other(),
			value: channels.reduce((s, c) => s + c.formats.other, 0),
			colorVar: "var(--chart-1)",
		},
	];

	const linkHealthSegments: SegmentItem[] = [
		{
			key: "alive",
			label: m.stats_link_alive(),
			value: channels.reduce((s, c) => s + c.linkStatuses.alive, 0),
			colorVar: "var(--chart-3)",
		},
		{
			key: "partial",
			label: m.stats_link_partial(),
			value: channels.reduce((s, c) => s + c.linkStatuses.partial, 0),
			colorVar: "var(--chart-4)",
		},
		{
			key: "dead",
			label: m.stats_link_dead(),
			value: channels.reduce((s, c) => s + c.linkStatuses.dead, 0),
			colorVar: "var(--chart-5)",
		},
		{
			key: "unknown",
			label: m.stats_link_unknown(),
			value: channels.reduce((s, c) => s + c.linkStatuses.unknown, 0),
			colorVar: "var(--chart-2)",
		},
		{
			key: "unchecked",
			label: m.stats_link_unchecked(),
			value: channels.reduce((s, c) => s + c.linkStatuses.unchecked, 0),
			colorVar: "var(--muted-foreground)",
		},
	];

	const totalWithCovers = channels.reduce((s, c) => s + c.withCovers, 0);
	const totalWeb = channels.reduce((s, c) => s + c.sources.web, 0);
	const totalDiscord = channels.reduce((s, c) => s + c.sources.discord, 0);

	return {
		channelSegments,
		formatSegments,
		linkHealthSegments,
		totalWithCovers,
		totalWeb,
		totalDiscord,
	};
}

function StatsContent({ canAccessCollections }: { canAccessCollections: boolean }) {
	const { data } = useSuspenseQuery(statsOverviewQueryOptions());
	const { summary, collections, missingByFormat, changelog } = data;
	const {
		channelSegments,
		formatSegments,
		linkHealthSegments,
		totalWithCovers,
		totalWeb,
		totalDiscord,
	} = buildSharingRollups(data);

	const totalRequests = summary.openUploadRequests + summary.fulfilledUploadRequests;
	const fulfillmentPct =
		totalRequests > 0 ? Math.round((summary.fulfilledUploadRequests / totalRequests) * 100) : 0;
	const coverPct =
		summary.totalSharedReleases > 0
			? Math.round((totalWithCovers / summary.totalSharedReleases) * 100)
			: 0;

	const kpis: KpiItem[] = [
		{
			label: m.stats_kpi_shared_releases(),
			value: NUMBER_FORMAT.format(summary.totalSharedReleases),
			sub: m.stats_kpi_named_uploaders({
				count: NUMBER_FORMAT.format(summary.uniqueUploaders),
			}),
			icon: "lucide--share-2",
		},
		...(canAccessCollections
			? [
					{
						label: m.stats_kpi_circles(),
						value: NUMBER_FORMAT.format(summary.totalCircles),
						sub: m.stats_kpi_releases_sub({
							count: NUMBER_FORMAT.format(summary.totalCollectionReleases),
						}),
						icon: "lucide--disc-3",
					},
					{
						label: m.stats_kpi_indexed_tracks(),
						value: NUMBER_FORMAT.format(summary.totalCollectionTracks),
						sub: m.stats_kpi_avg_tracks({ avg: collections.avgTracksPerRelease }),
						icon: "lucide--music-2",
					},
					{
						label: m.stats_kpi_missing_releases(),
						value: NUMBER_FORMAT.format(summary.totalMissingReleases),
						sub: m.stats_kpi_circles_sub({
							count: NUMBER_FORMAT.format(summary.totalMissingDiscographies),
						}),
						icon: "lucide--search-x",
					},
				]
			: []),
		{
			label: m.stats_kpi_requests_fulfilled(),
			value: totalRequests > 0 ? `${fulfillmentPct}%` : "—",
			sub: m.stats_kpi_requests_sub({
				fulfilled: NUMBER_FORMAT.format(summary.fulfilledUploadRequests),
				total: NUMBER_FORMAT.format(totalRequests),
			}),
			icon: "lucide--check-circle-2",
		},
	];

	const collectionStatusSegments: SegmentItem[] = [
		{
			key: "complete",
			label: m.grammar_circle_complete(),
			value: collections.byStatus.complete,
			colorVar: "var(--chart-3)",
		},
		{
			key: "incomplete",
			label: m.grammar_circle_incomplete(),
			value: collections.byStatus.incomplete,
			colorVar: "var(--chart-4)",
		},
		{
			key: "missing",
			label: m.grammar_circle_missing(),
			value: collections.byStatus.missing,
			colorVar: "var(--chart-5)",
		},
	];

	const missingFormatSegments: SegmentItem[] = [
		{
			key: "lossless",
			label: m.grammar_format_lossless(),
			value: missingByFormat.lossless,
			colorVar: "var(--chart-3)",
		},
		{
			key: "log100",
			label: m.grammar_format_log100(),
			value: missingByFormat.log100,
			colorVar: "var(--chart-2)",
		},
		{
			key: "any",
			label: m.grammar_format_any(),
			value: missingByFormat.any,
			colorVar: "var(--chart-4)",
		},
		{
			key: "other",
			label: m.grammar_format_other(),
			value: missingByFormat.other,
			colorVar: "var(--chart-1)",
		},
	];

	const changeLogActionSegments: SegmentItem[] = [
		{
			key: "added",
			label: m.grammar_action_added(),
			value: changelog.byAction.added,
			colorVar: "var(--chart-3)",
		},
		{
			key: "updated",
			label: m.grammar_action_updated(),
			value: changelog.byAction.updated,
			colorVar: "var(--chart-2)",
		},
		{
			key: "retagged",
			label: m.grammar_action_retagged(),
			value: changelog.byAction.retagged,
			colorVar: "var(--chart-4)",
		},
		{
			key: "changed",
			label: m.grammar_action_changed(),
			value: changelog.byAction.changed,
			colorVar: "var(--chart-1)",
		},
		{
			key: "removed",
			label: m.grammar_action_removed(),
			value: changelog.byAction.removed,
			colorVar: "var(--chart-5)",
		},
		{
			key: "other",
			label: m.grammar_action_other(),
			value: changelog.byAction.other,
			colorVar: "var(--muted-foreground)",
		},
	];

	return (
		<div id="stats-content" tabIndex={-1} className="mt-2 space-y-3">
			<KpiStrip items={kpis} />

			<UploaderLeaderboard leaderboards={data.leaderboards} />

			<MonthlyActivityChart data={data.monthlySharing} />

			<div className="grid gap-3 md:grid-cols-2">
				<StatsCard
					id="sharing-channels"
					title={m.stats_channel_format_title()}
					description={m.stats_channel_format_desc({
						coverPct,
						discord: NUMBER_FORMAT.format(totalDiscord),
						web: NUMBER_FORMAT.format(totalWeb),
					})}
				>
					<div className="space-y-4">
						<div className="space-y-1.5">
							<h3 className="text-[0.7rem] text-muted-foreground">
								{m.stats_by_channel()}
							</h3>
							<SegmentedBar items={channelSegments} />
						</div>
						<div className="space-y-1.5">
							<h3 className="text-[0.7rem] text-muted-foreground">
								{m.stats_by_format()}
							</h3>
							<SegmentedBar items={formatSegments} />
						</div>
					</div>
				</StatsCard>

				<StatsCard
					id="link-health"
					title={m.stats_link_health_title()}
					description={m.stats_link_health_desc()}
				>
					<SegmentedBar items={linkHealthSegments} />
				</StatsCard>

				<StatsCard
					id="top-hosts"
					title={m.stats_top_hosts_title()}
					description={m.stats_top_hosts_desc()}
				>
					<TopHostsList hosts={data.topHosts} />
				</StatsCard>

				<StatsCard
					id="top-events"
					title={m.stats_top_events_title()}
					description={m.stats_top_events_desc()}
				>
					<TopEventsList events={data.topEvents} />
				</StatsCard>
			</div>

			{canAccessCollections && (
				<div className="grid gap-3 md:grid-cols-2">
					<StatsCard
						id="collections-status"
						title={m.stats_collections_overview_title()}
						description={m.stats_collections_overview_desc({
							releases: collections.avgReleasesPerCircle,
							tracks: collections.avgTracksPerRelease,
						})}
					>
						<div className="space-y-4">
							<SegmentedBar items={collectionStatusSegments} />
							<div className="space-y-2 border-t border-border/60 pt-3">
								<h3 className="text-[0.7rem] text-muted-foreground">
									{m.stats_top_circles_heading()}
								</h3>
								<TopCirclesList circles={collections.topCircles} />
							</div>
						</div>
					</StatsCard>

					<div className="flex flex-col gap-3">
						<StatsCard
							id="changelog-activity"
							title={m.stats_changelog_activity_title()}
							description={m.stats_changelog_entries_indexed({
								count: NUMBER_FORMAT.format(summary.totalChangeLogs),
							})}
						>
							<MiniSparkline points={changelog.monthlyTrend} />
							<SegmentedBar items={changeLogActionSegments} />
						</StatsCard>

						<StatsCard
							id="missing-community"
							title={m.stats_missing_pulse_title()}
							description={m.stats_missing_pulse_desc()}
						>
							<div className="space-y-4">
								<div className="space-y-1.5">
									<h3 className="text-[0.7rem] text-muted-foreground">
										{m.stats_missing_formats_heading()}
									</h3>
									<SegmentedBar items={missingFormatSegments} />
								</div>
								<dl className="grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-xs">
									<div>
										<dt className="text-[0.65rem] text-muted-foreground">
											{m.stats_approved_subs()}
										</dt>
										<dd className="font-medium text-foreground tabular-nums">
											{NUMBER_FORMAT.format(summary.submissionsApproved)}
										</dd>
									</div>
									<div>
										<dt className="text-[0.65rem] text-muted-foreground">
											{m.stats_pending_subs()}
										</dt>
										<dd className="font-medium text-foreground tabular-nums">
											{NUMBER_FORMAT.format(summary.submissionsPending)}
										</dd>
									</div>
									<div>
										<dt className="text-[0.65rem] text-muted-foreground">
											{m.stats_open_requests()}
										</dt>
										<dd className="font-medium text-foreground tabular-nums">
											{NUMBER_FORMAT.format(summary.openUploadRequests)}
										</dd>
									</div>
								</dl>
							</div>
						</StatsCard>
					</div>
				</div>
			)}
		</div>
	);
}
