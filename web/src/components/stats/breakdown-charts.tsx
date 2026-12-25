import { Link } from "@tanstack/react-router";
import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { DownloadHostIcon } from "@/components/download-host-icon";
import { StatusIndicator } from "@/components/status-indicator";

import { formatNumber } from "@/utils/format";
import { getCircleStatusLabel } from "@/utils/grammar";

import type {
	ChangelogMonthlyPoint,
	EventStatsEntry,
	HostStatsEntry,
	TopCircleEntry,
} from "@/types/stats";

const NUMBER_FORMAT = { format: formatNumber };

export type SegmentItem = {
	key: string;
	label: string;
	value: number;
	colorVar: string;
};

export function SegmentedBar({
	items,
	emptyLabel,
}: {
	items: readonly SegmentItem[];
	emptyLabel?: string;
}) {
	const total = items.reduce((acc, item) => acc + item.value, 0);
	if (total === 0) {
		return (
			<div className="py-3 text-xs text-muted-foreground">
				{emptyLabel ?? m.stats_no_data()}
			</div>
		);
	}

	return (
		<div className="space-y-2.5">
			<div
				className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
				role="img"
				aria-label={items.map((i) => `${i.label}: ${i.value}`).join(", ")}
			>
				{items
					.filter((item) => item.value > 0)
					.map((item) => (
						<div
							key={item.key}
							className="h-full first:rounded-l-full last:rounded-r-full"
							style={{
								width: `${(item.value / total) * 100}%`,
								backgroundColor: item.colorVar,
							}}
							title={`${item.label}: ${NUMBER_FORMAT.format(item.value)} (${((item.value / total) * 100).toFixed(1)}%)`}
						/>
					))}
			</div>

			<ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
				{items.map((item) => {
					const pct = total > 0 ? ((item.value / total) * 100).toFixed(1) : "0.0";
					return (
						<li key={item.key} className="flex items-center justify-between gap-2">
							<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
								<span
									className="size-2 shrink-0 rounded-xs"
									style={{ backgroundColor: item.colorVar }}
									aria-hidden="true"
								/>
								<span className="truncate">{item.label}</span>
							</span>
							<span className="shrink-0 text-foreground tabular-nums">
								{NUMBER_FORMAT.format(item.value)}{" "}
								<span className="text-[0.65rem] text-muted-foreground">
									({pct}%)
								</span>
							</span>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

export function TopHostsList({ hosts }: { hosts: readonly HostStatsEntry[] }) {
	if (hosts.length === 0) {
		return (
			<div className="py-3 text-xs text-muted-foreground">{m.stats_no_download_links()}</div>
		);
	}
	const maxLinks = Math.max(1, ...hosts.map((h) => h.totalLinks));

	return (
		<ul className="space-y-2 text-xs">
			{hosts.map((host) => {
				const widthPct = Math.max((host.totalLinks / maxLinks) * 100, 2);
				const checked = host.aliveLinks + host.deadLinks;
				const alivePct = checked > 0 ? Math.round((host.aliveLinks / checked) * 100) : null;

				return (
					<li key={host.host} className="space-y-1">
						<div className="flex items-center justify-between gap-2">
							<span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
								<DownloadHostIcon host={host.host} />
								<span className="truncate">{host.host}</span>
							</span>
							<span className="shrink-0 text-muted-foreground tabular-nums">
								{NUMBER_FORMAT.format(host.totalLinks)}
								{alivePct !== null ? (
									<span className="ml-1.5 text-[0.65rem]">
										{m.stats_alive_pct({ pct: alivePct })}
									</span>
								) : null}
							</span>
						</div>
						<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
							<div
								className="h-full rounded-full bg-(--chart-2)"
								style={{ width: `${widthPct}%` }}
							/>
						</div>
					</li>
				);
			})}
		</ul>
	);
}

export function TopEventsList({ events }: { events: readonly EventStatsEntry[] }) {
	if (events.length === 0) {
		return <div className="py-3 text-xs text-muted-foreground">{m.stats_no_events()}</div>;
	}
	const maxCount = Math.max(1, ...events.map((e) => e.count));

	return (
		<ul className="space-y-2 text-xs">
			{events.map((entry) => {
				const widthPct = Math.max((entry.count / maxCount) * 100, 2);
				return (
					<li key={entry.event} className="space-y-1">
						<div className="flex items-center justify-between gap-2">
							<span
								className="truncate font-medium text-foreground"
								title={entry.event}
							>
								{entry.event}
							</span>
							<span className="shrink-0 text-muted-foreground tabular-nums">
								{NUMBER_FORMAT.format(entry.count)}
							</span>
						</div>
						<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
							<div
								className="h-full rounded-full bg-(--chart-4)"
								style={{ width: `${widthPct}%` }}
							/>
						</div>
					</li>
				);
			})}
		</ul>
	);
}

export function TopCirclesList({ circles }: { circles: readonly TopCircleEntry[] }) {
	if (circles.length === 0) {
		return <div className="py-3 text-xs text-muted-foreground">{m.stats_no_circles()}</div>;
	}
	const maxReleases = Math.max(1, ...circles.map((c) => c.releaseCount));

	return (
		<ul className="space-y-2 text-xs">
			{circles.map((circle) => {
				const widthPct = Math.max((circle.releaseCount / maxReleases) * 100, 2);
				return (
					<li key={circle.id} className="space-y-1">
						<div className="flex items-center justify-between gap-2">
							<div className="flex min-w-0 items-center gap-1.5">
								<Link
									to="/"
									search={{ circleId: circle.id }}
									className="truncate font-medium text-foreground hover:underline"
									title={circle.name}
								>
									{circle.name}
								</Link>
								<StatusIndicator
									status={circle.status}
									statusText={getCircleStatusLabel(circle.status)}
								/>
							</div>
							<span className="shrink-0 text-muted-foreground tabular-nums">
								{m.stats_circle_rel_short({
									count: NUMBER_FORMAT.format(circle.releaseCount),
								})}
								{circle.trackCount > 0 ? (
									<span className="hidden text-[0.65rem] sm:inline">
										{" "}
										&middot;{" "}
										{m.stats_circle_trk_short({
											count: NUMBER_FORMAT.format(circle.trackCount),
										})}
									</span>
								) : null}
							</span>
						</div>
						<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
							<div
								className="h-full rounded-full bg-(--chart-1)"
								style={{ width: `${widthPct}%` }}
							/>
						</div>
					</li>
				);
			})}
		</ul>
	);
}

export function MiniSparkline({
	points,
	className,
}: {
	points: readonly ChangelogMonthlyPoint[];
	className?: string;
}) {
	if (points.length === 0) return null;
	const max = Math.max(1, ...points.map((p) => p.count));
	const width = 260;
	const height = 44;
	const slot = width / points.length;
	const barW = Math.max(4, slot - 4);

	return (
		<div className={cn("space-y-1", className)}>
			<svg
				viewBox={`0 0 ${width} ${height}`}
				role="img"
				aria-label={m.stats_changelog_sparkline_aria()}
				className="h-11 w-full"
				preserveAspectRatio="none"
			>
				{points.map((pt, idx) => {
					const h = pt.count > 0 ? Math.max(3, (pt.count / max) * (height - 4)) : 1;
					const x = idx * slot + (slot - barW) / 2;
					const y = height - h;
					return (
						<rect
							key={pt.month}
							x={x}
							y={y}
							width={barW}
							height={h}
							rx={1}
							fill={pt.count > 0 ? "var(--chart-3)" : "var(--muted)"}
						>
							<title>
								{pt.month}: {NUMBER_FORMAT.format(pt.count)}
							</title>
						</rect>
					);
				})}
			</svg>
			<div className="flex items-center justify-between text-[0.65rem] text-muted-foreground tabular-nums">
				<span>{points[0]?.month}</span>
				<span>{points[points.length - 1]?.month}</span>
			</div>
		</div>
	);
}
