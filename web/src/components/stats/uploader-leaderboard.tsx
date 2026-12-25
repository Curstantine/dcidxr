import { cn } from "cn";
import { useId, useState } from "react";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { StatsCard } from "@/components/stats/stat-cards";

import { formatDateDisplay } from "@/utils/date";
import { formatNumber } from "@/utils/format";

import type { StatsChannelFilter, StatsOverview, StatsTimeframe } from "@/types/stats";

function getChannelTabs(): readonly { value: StatsChannelFilter; label: string }[] {
	return [
		{ value: "all", label: m.grammar_all_channels() },
		{ value: "upload", label: "#upload-sharing" },
		{ value: "ost", label: "#ost-sharing" },
		{ value: "misc", label: "#misc-sharing" },
	];
}

function getTimeframeOptions(): readonly { value: StatsTimeframe; label: string }[] {
	return [
		{ value: "all", label: m.stats_range_all_time() },
		{ value: "12m", label: m.stats_range_12m() },
		{ value: "30d", label: m.stats_range_30d() },
	];
}

const NUMBER_FORMAT = { format: formatNumber };

function rankBadgeClass(rank: number): string {
	if (rank === 1) return "border-(--chart-4)/50 bg-(--chart-4)/15 text-foreground";
	if (rank === 2) return "border-border bg-secondary text-foreground";
	if (rank === 3) return "border-(--chart-1)/40 bg-(--chart-1)/10 text-foreground";
	return "text-muted-foreground";
}

export function UploaderLeaderboard({
	leaderboards,
}: {
	leaderboards: StatsOverview["leaderboards"];
}) {
	const [channel, setChannel] = useState<StatsChannelFilter>("all");
	const [timeframe, setTimeframe] = useState<StatsTimeframe>("all");
	const [showAll, setShowAll] = useState(false);
	const captionId = useId();
	const CHANNEL_TABS = getChannelTabs();
	const TIMEFRAME_OPTIONS = getTimeframeOptions();

	const slice = leaderboards[timeframe][channel];
	const visibleEntries = showAll ? slice.entries : slice.entries.slice(0, 10);
	const maxTotal = slice.entries[0]?.total ?? 1;

	const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
		let nextIdx: number | null = null;
		if (event.key === "ArrowRight") nextIdx = (idx + 1) % CHANNEL_TABS.length;
		if (event.key === "ArrowLeft") {
			nextIdx = (idx - 1 + CHANNEL_TABS.length) % CHANNEL_TABS.length;
		}
		if (event.key === "Home") nextIdx = 0;
		if (event.key === "End") nextIdx = CHANNEL_TABS.length - 1;
		if (nextIdx === null) return;
		event.preventDefault();
		const next = CHANNEL_TABS[nextIdx];
		setChannel(next.value);
		const btn =
			event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[
				nextIdx
			];
		btn?.focus();
	};

	return (
		<StatsCard
			id="leaderboard"
			title={m.stats_top_uploaders_title()}
			description={m.stats_top_uploaders_description()}
			actions={
				<div
					role="group"
					aria-label={m.stats_leaderboard_timeframe_aria()}
					className="inline-flex items-center rounded-md border border-border bg-background p-0.5"
				>
					{TIMEFRAME_OPTIONS.map((opt) => {
						const active = timeframe === opt.value;
						return (
							<button
								key={opt.value}
								type="button"
								aria-pressed={active}
								onClick={() => setTimeframe(opt.value)}
								className={cn(
									"rounded-sm px-2 py-0.5 text-[0.7rem] transition-colors focus-visible:outline-2 focus-visible:outline-ring",
									active
										? "bg-accent font-medium text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{opt.label}
							</button>
						);
					})}
				</div>
			}
		>
			<div
				role="tablist"
				aria-label={m.stats_channel_filter_aria()}
				className="flex items-center gap-1 overflow-x-auto border-b border-border"
			>
				{CHANNEL_TABS.map((tab, idx) => {
					const selected = channel === tab.value;
					return (
						<button
							key={tab.value}
							type="button"
							role="tab"
							aria-selected={selected}
							tabIndex={selected ? 0 : -1}
							onClick={() => setChannel(tab.value)}
							onKeyDown={(e) => handleTabKeyDown(e, idx)}
							className={cn(
								"relative shrink-0 px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
								selected
									? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{tab.label}
						</button>
					);
				})}
			</div>

			{visibleEntries.length === 0 ? (
				<div className="py-6 text-center text-xs text-muted-foreground">
					No attributed uploads in this timeframe yet.
				</div>
			) : (
				<div
					tabIndex={0}
					role="region"
					aria-labelledby={captionId}
					className="stats-table-wrapper rounded-sm border border-border/60"
				>
					<table className="stats-leaderboard-table w-full text-xs">
						<caption id={captionId} className="sr-only">
							Top uploaders for {channel === "all" ? "all sharing channels" : channel}{" "}
							({timeframe})
						</caption>
						<thead className="bg-muted/80 text-left text-[0.7rem] text-muted-foreground backdrop-blur-xs">
							<tr>
								<th
									scope="col"
									className="w-10 border-b border-border px-2.5 py-1.5 font-normal"
								>
									#
								</th>
								<th
									scope="col"
									className="border-b border-border px-2.5 py-1.5 font-normal"
								>
									Uploader
								</th>
								<th
									scope="col"
									className="w-40 border-b border-border px-2.5 py-1.5 font-normal"
								>
									Distribution
								</th>
								<th
									scope="col"
									className="w-20 border-b border-border px-2.5 py-1.5 text-right font-normal"
								>
									Uploads
								</th>
								<th
									scope="col"
									className="w-16 border-b border-border px-2.5 py-1.5 text-right font-normal"
								>
									Share
								</th>
								<th
									scope="col"
									className="w-20 border-b border-border px-2.5 py-1.5 text-right font-normal"
								>
									Lossless
								</th>
								<th
									scope="col"
									className="w-28 border-b border-border px-2.5 py-1.5 text-right font-normal"
								>
									Last upload
								</th>
							</tr>
						</thead>
						<tbody>
							{visibleEntries.map((entry, idx) => {
								const rank = idx + 1;
								const widthPct = Math.max((entry.total / maxTotal) * 100, 2);
								const losslessPct =
									entry.total > 0
										? Math.round((entry.losslessCount / entry.total) * 100)
										: 0;
								const lastDate = formatDateDisplay(entry.lastUploadAt);

								const uploadSeg =
									entry.total > 0 ? (entry.upload / entry.total) * 100 : 0;
								const ostSeg =
									entry.total > 0 ? (entry.ost / entry.total) * 100 : 0;
								const miscSeg =
									entry.total > 0 ? (entry.misc / entry.total) * 100 : 0;

								return (
									<tr
										key={entry.name}
										className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-muted/30"
									>
										<td data-label="Rank" className="px-2.5 py-2 tabular-nums">
											<span
												className={cn(
													"inline-flex size-5 items-center justify-center rounded-sm border text-[0.65rem] font-medium",
													rank <= 3
														? rankBadgeClass(rank)
														: "border-transparent text-muted-foreground",
												)}
											>
												{rank}
											</span>
										</td>
										<th
											scope="row"
											className="max-w-[14rem] truncate px-2.5 py-2 text-left font-medium text-foreground"
											title={entry.name}
										>
											{entry.name}
										</th>
										<td data-label="Mix" className="px-2.5 py-2">
											<div
												className="h-2 w-full min-w-24 overflow-hidden rounded-full bg-muted"
												title={
													channel === "all"
														? `Upload: ${entry.upload} | OST: ${entry.ost} | Misc: ${entry.misc}`
														: `${NUMBER_FORMAT.format(entry.total)} releases`
												}
											>
												{channel === "all" ? (
													<div
														className="flex h-full overflow-hidden rounded-full"
														style={{ width: `${widthPct}%` }}
													>
														{entry.upload > 0 ? (
															<div
																className="h-full bg-(--chart-1)"
																style={{ width: `${uploadSeg}%` }}
															/>
														) : null}
														{entry.ost > 0 ? (
															<div
																className="h-full bg-(--chart-2)"
																style={{ width: `${ostSeg}%` }}
															/>
														) : null}
														{entry.misc > 0 ? (
															<div
																className="h-full bg-(--chart-3)"
																style={{ width: `${miscSeg}%` }}
															/>
														) : null}
													</div>
												) : (
													<div
														className={cn(
															"h-full rounded-full",
															channel === "upload" &&
																"bg-(--chart-1)",
															channel === "ost" && "bg-(--chart-2)",
															channel === "misc" && "bg-(--chart-3)",
														)}
														style={{ width: `${widthPct}%` }}
													/>
												)}
											</div>
										</td>
										<td
											data-label="Uploads"
											className="px-2.5 py-2 text-right font-medium text-foreground tabular-nums"
										>
											{NUMBER_FORMAT.format(entry.total)}
										</td>
										<td
											data-label="Share"
											className="px-2.5 py-2 text-right text-muted-foreground tabular-nums"
										>
											{entry.sharePct.toFixed(1)}%
										</td>
										<td
											data-label="Lossless"
											className="px-2.5 py-2 text-right tabular-nums"
										>
											<Badge variant="outline" className="font-normal">
												{losslessPct}%
											</Badge>
										</td>
										<td
											data-label="Last upload"
											className="px-2.5 py-2 text-right whitespace-nowrap text-muted-foreground tabular-nums"
										>
											{lastDate.iso ? (
												<time dateTime={lastDate.iso}>
													{lastDate.label}
												</time>
											) : (
												"—"
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			<div className="flex flex-wrap items-center justify-between gap-2 text-[0.7rem] text-muted-foreground">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
					<span className="tabular-nums">
						{NUMBER_FORMAT.format(slice.uniqueUploaders)} named uploaders &middot;{" "}
						{NUMBER_FORMAT.format(slice.attributedTotal)} attributed releases
					</span>
					{slice.anonymousTotal > 0 ? (
						<span className="tabular-nums">
							({NUMBER_FORMAT.format(slice.anonymousTotal)} anonymous/unattributed
							excluded)
						</span>
					) : null}
					{channel === "all" ? (
						<span className="inline-flex items-center gap-2">
							<span className="inline-flex items-center gap-1">
								<span
									className="size-2 rounded-xs bg-(--chart-1)"
									aria-hidden="true"
								/>
								Upload
							</span>
							<span className="inline-flex items-center gap-1">
								<span
									className="size-2 rounded-xs bg-(--chart-2)"
									aria-hidden="true"
								/>
								OST
							</span>
							<span className="inline-flex items-center gap-1">
								<span
									className="size-2 rounded-xs bg-(--chart-3)"
									aria-hidden="true"
								/>
								Misc
							</span>
						</span>
					) : null}
				</div>

				{slice.entries.length > 10 ? (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="h-6 px-2 text-[0.7rem]"
						onClick={() => setShowAll((prev) => !prev)}
					>
						{showAll ? "Show top 10" : `Show top ${slice.entries.length}`}
					</Button>
				) : null}
			</div>
		</StatsCard>
	);
}
