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
	const { isAdmin } = Route.useRouteContext();

	return (
		<PageShell
			isAdmin={isAdmin}
			title={m.stats_title()}
			skipTo="#stats-content"
			skipLabel={m.nav_skip_stats()}
			footer={<StatsFooter isAdmin={isAdmin} />}
		>
			<Suspense fallback={<ResultsFallback />}>
				<StatsContent />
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
			label: "Lossless",
			value: channels.reduce((s, c) => s + c.formats.lossless, 0),
			colorVar: "var(--chart-3)",
		},
		{
			key: "lossy",
			label: "Lossy",
			value: channels.reduce((s, c) => s + c.formats.lossy, 0),
			colorVar: "var(--chart-4)",
		},
		{
			key: "other",
			label: "Other",
			value: channels.reduce((s, c) => s + c.formats.other, 0),
			colorVar: "var(--chart-1)",
		},
	];

	const linkHealthSegments: SegmentItem[] = [
		{
			key: "alive",
			label: "Alive",
			value: channels.reduce((s, c) => s + c.linkStatuses.alive, 0),
			colorVar: "var(--chart-3)",
		},
		{
			key: "partial",
			label: "Partial",
			value: channels.reduce((s, c) => s + c.linkStatuses.partial, 0),
			colorVar: "var(--chart-4)",
		},
		{
			key: "dead",
			label: "Dead",
			value: channels.reduce((s, c) => s + c.linkStatuses.dead, 0),
			colorVar: "var(--chart-5)",
		},
		{
			key: "unknown",
			label: "Unknown",
			value: channels.reduce((s, c) => s + c.linkStatuses.unknown, 0),
			colorVar: "var(--chart-2)",
		},
		{
			key: "unchecked",
			label: "Unchecked",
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

function StatsContent() {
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
			label: "Shared Releases",
			value: NUMBER_FORMAT.format(summary.totalSharedReleases),
			sub: `${NUMBER_FORMAT.format(summary.uniqueUploaders)} named uploaders`,
			icon: "lucide--share-2",
		},
		{
			label: "Circles",
			value: NUMBER_FORMAT.format(summary.totalCircles),
			sub: `${NUMBER_FORMAT.format(summary.totalCollectionReleases)} releases`,
			icon: "lucide--disc-3",
		},
		{
			label: "Indexed Tracks",
			value: NUMBER_FORMAT.format(summary.totalCollectionTracks),
			sub: `avg ${collections.avgTracksPerRelease} / release`,
			icon: "lucide--music-2",
		},
		{
			label: "Missing Releases",
			value: NUMBER_FORMAT.format(summary.totalMissingReleases),
			sub: `${NUMBER_FORMAT.format(summary.totalMissingDiscographies)} circles`,
			icon: "lucide--search-x",
		},
		{
			label: "Requests Fulfilled",
			value: totalRequests > 0 ? `${fulfillmentPct}%` : "—",
			sub: `${NUMBER_FORMAT.format(summary.fulfilledUploadRequests)} / ${NUMBER_FORMAT.format(totalRequests)} total`,
			icon: "lucide--check-circle-2",
		},
	];

	const collectionStatusSegments: SegmentItem[] = [
		{
			key: "complete",
			label: "Complete",
			value: collections.byStatus.complete,
			colorVar: "var(--chart-3)",
		},
		{
			key: "incomplete",
			label: "Incomplete",
			value: collections.byStatus.incomplete,
			colorVar: "var(--chart-4)",
		},
		{
			key: "missing",
			label: "Missing",
			value: collections.byStatus.missing,
			colorVar: "var(--chart-5)",
		},
	];

	const missingFormatSegments: SegmentItem[] = [
		{
			key: "lossless",
			label: "Lossless",
			value: missingByFormat.lossless,
			colorVar: "var(--chart-3)",
		},
		{
			key: "log100",
			label: "100% Log",
			value: missingByFormat.log100,
			colorVar: "var(--chart-2)",
		},
		{
			key: "any",
			label: "Any format",
			value: missingByFormat.any,
			colorVar: "var(--chart-4)",
		},
		{
			key: "other",
			label: "Other",
			value: missingByFormat.other,
			colorVar: "var(--chart-1)",
		},
	];

	const changeLogActionSegments: SegmentItem[] = [
		{
			key: "added",
			label: "Added",
			value: changelog.byAction.added,
			colorVar: "var(--chart-3)",
		},
		{
			key: "updated",
			label: "Updated",
			value: changelog.byAction.updated,
			colorVar: "var(--chart-2)",
		},
		{
			key: "retagged",
			label: "Re-tagged",
			value: changelog.byAction.retagged,
			colorVar: "var(--chart-4)",
		},
		{
			key: "changed",
			label: "Changed",
			value: changelog.byAction.changed,
			colorVar: "var(--chart-1)",
		},
		{
			key: "removed",
			label: "Removed",
			value: changelog.byAction.removed,
			colorVar: "var(--chart-5)",
		},
		{
			key: "other",
			label: "Other",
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
					title="Channel & Format Mix"
					description={`${coverPct}% with cover art · ${NUMBER_FORMAT.format(totalDiscord)} Discord · ${NUMBER_FORMAT.format(totalWeb)} Web`}
				>
					<div className="space-y-4">
						<div className="space-y-1.5">
							<h3 className="text-[0.7rem] text-muted-foreground">By channel</h3>
							<SegmentedBar items={channelSegments} />
						</div>
						<div className="space-y-1.5">
							<h3 className="text-[0.7rem] text-muted-foreground">By format</h3>
							<SegmentedBar items={formatSegments} />
						</div>
					</div>
				</StatsCard>

				<StatsCard
					id="link-health"
					title="Link Health"
					description="Status of download links across all sharing channels."
				>
					<SegmentedBar items={linkHealthSegments} />
				</StatsCard>

				<StatsCard
					id="top-hosts"
					title="Top Download Hosts"
					description="Most used mirrors and verified alive rates."
				>
					<TopHostsList hosts={data.topHosts} />
				</StatsCard>

				<StatsCard
					id="top-events"
					title="Top Events"
					description="Most represented release events in sharing channels."
				>
					<TopEventsList events={data.topEvents} />
				</StatsCard>
			</div>

			<div className="grid gap-3 md:grid-cols-2">
				<StatsCard
					id="collections-status"
					title="Collections Overview"
					description={`avg ${collections.avgReleasesPerCircle} releases/circle · ${collections.avgTracksPerRelease} tracks/release`}
				>
					<div className="space-y-4">
						<SegmentedBar items={collectionStatusSegments} />
						<div className="space-y-2 border-t border-border/60 pt-3">
							<h3 className="text-[0.7rem] text-muted-foreground">
								Top 10 largest circles
							</h3>
							<TopCirclesList circles={collections.topCircles} />
						</div>
					</div>
				</StatsCard>

				<div className="flex flex-col gap-3">
					<StatsCard
						id="changelog-activity"
						title="Changelog Activity"
						description={`${NUMBER_FORMAT.format(summary.totalChangeLogs)} entries indexed`}
					>
						<MiniSparkline points={changelog.monthlyTrend} />
						<SegmentedBar items={changeLogActionSegments} />
					</StatsCard>

					<StatsCard
						id="missing-community"
						title="Missing & Community Pulse"
						description="Wanted formats and web submission activity."
					>
						<div className="space-y-4">
							<div className="space-y-1.5">
								<h3 className="text-[0.7rem] text-muted-foreground">
									Missing release formats
								</h3>
								<SegmentedBar items={missingFormatSegments} />
							</div>
							<dl className="grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-xs">
								<div>
									<dt className="text-[0.65rem] text-muted-foreground">
										Approved subs
									</dt>
									<dd className="font-medium text-foreground tabular-nums">
										{NUMBER_FORMAT.format(summary.submissionsApproved)}
									</dd>
								</div>
								<div>
									<dt className="text-[0.65rem] text-muted-foreground">
										Pending subs
									</dt>
									<dd className="font-medium text-foreground tabular-nums">
										{NUMBER_FORMAT.format(summary.submissionsPending)}
									</dd>
								</div>
								<div>
									<dt className="text-[0.65rem] text-muted-foreground">
										Open requests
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
		</div>
	);
}
