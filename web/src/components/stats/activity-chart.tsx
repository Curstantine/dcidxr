import { cn } from "cn";
import { useState } from "react";

import { m } from "@/paraglide/messages";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/empty";
import { StatsCard } from "@/components/stats/stat-cards";

import { formatMonthLabel } from "@/utils/date";
import { formatNumber } from "@/utils/format";

import type { ShareChannel } from "@/types/sharing";
import type { MonthlySharingPoint } from "@/types/stats";

type RangeOption = "12m" | "24m" | "all";

function getRangeOptions(): readonly { value: RangeOption; label: string }[] {
	return [
		{ value: "12m", label: m.stats_range_12m() },
		{ value: "24m", label: m.stats_range_24m() },
		{ value: "all", label: m.stats_range_all() },
	];
}

const CHANNEL_META: readonly { key: ShareChannel; label: string; colorVar: string }[] = [
	{ key: "upload", label: "#upload-sharing", colorVar: "var(--chart-1)" },
	{ key: "ost", label: "#ost-sharing", colorVar: "var(--chart-2)" },
	{ key: "misc", label: "#misc-sharing", colorVar: "var(--chart-3)" },
];

export function MonthlyActivityChart({ data }: { data: readonly MonthlySharingPoint[] }) {
	const [range, setRange] = useState<RangeOption>("24m");
	const [enabled, setEnabled] = useState<Record<ShareChannel, boolean>>({
		upload: true,
		ost: true,
		misc: true,
	});
	const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

	const visibleData =
		range === "12m" ? data.slice(-12) : range === "24m" ? data.slice(-24) : data;

	const totals = visibleData.map(
		(point) =>
			(enabled.upload ? point.upload : 0) +
			(enabled.ost ? point.ost : 0) +
			(enabled.misc ? point.misc : 0),
	);
	const maxTotal = Math.max(1, ...totals);
	const periodSum = totals.reduce((acc, v) => acc + v, 0);

	const activeIdx =
		hoveredIdx !== null && hoveredIdx < visibleData.length
			? hoveredIdx
			: visibleData.length > 0
				? visibleData.length - 1
				: null;
	const activePoint = activeIdx !== null ? visibleData[activeIdx] : null;
	const activeTotal = activeIdx !== null ? totals[activeIdx] : 0;

	const toggleChannel = (ch: ShareChannel) => {
		setEnabled((prev) => {
			const next = { ...prev, [ch]: !prev[ch] };
			// Ensure at least one channel stays visible.
			if (!next.upload && !next.ost && !next.misc) return prev;
			return next;
		});
	};

	const chartHeight = 148;
	const chartWidth = 760;
	const padTop = 8;
	const padBottom = 20;
	const plotHeight = chartHeight - padTop - padBottom;
	const count = visibleData.length;
	const slotWidth = count > 0 ? chartWidth / count : chartWidth;
	const barWidth = Math.max(2, Math.min(28, slotWidth * 0.72));
	const labelEvery = count <= 12 ? 1 : count <= 24 ? 3 : Math.ceil(count / 8);

	return (
		<StatsCard
			id="activity"
			title={m.stats_monthly_activity_title()}
			description={m.stats_releases_across_channels({ count: formatNumber(periodSum) })}
			actions={
				<div
					role="group"
					aria-label={m.stats_chart_range_aria()}
					className="inline-flex items-center rounded-md border border-border bg-background p-0.5"
				>
					{getRangeOptions().map((opt) => {
						const active = range === opt.value;
						return (
							<button
								key={opt.value}
								type="button"
								aria-pressed={active}
								onClick={() => {
									setRange(opt.value);
									setHoveredIdx(null);
								}}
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
			{visibleData.length === 0 ? (
				<Empty className="py-8 md:py-8">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<span className="iconify lucide--bar-chart-3" aria-hidden="true" />
						</EmptyMedia>
						<EmptyDescription>{m.stats_no_sharing_history()}</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<>
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
						<div className="flex flex-wrap items-center gap-2">
							{CHANNEL_META.map((ch) => {
								const isOn = enabled[ch.key];
								return (
									<button
										key={ch.key}
										type="button"
										aria-pressed={isOn}
										onClick={() => toggleChannel(ch.key)}
										className={cn(
											"inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-[0.7rem] transition-opacity focus-visible:outline-2 focus-visible:outline-ring",
											isOn
												? "border-border text-foreground"
												: "border-border/50 text-muted-foreground opacity-45",
										)}
									>
										<span
											className="size-2 rounded-xs"
											style={{ backgroundColor: ch.colorVar }}
											aria-hidden="true"
										/>
										<span>{ch.label}</span>
									</button>
								);
							})}
						</div>

						{activePoint ? (
							<div
								aria-live="polite"
								className="flex flex-wrap items-center gap-x-2 text-[0.7rem] text-muted-foreground tabular-nums"
							>
								<span className="font-medium text-foreground">
									{formatMonthLabel(activePoint.month)}
								</span>
								<span>
									{m.stats_active_total({ count: formatNumber(activeTotal) })}
								</span>
								{enabled.upload ? <span>U: {activePoint.upload}</span> : null}
								{enabled.ost ? <span>O: {activePoint.ost}</span> : null}
								{enabled.misc ? <span>M: {activePoint.misc}</span> : null}
							</div>
						) : null}
					</div>

					<div className="w-full overflow-hidden">
						<svg
							viewBox={`0 0 ${chartWidth} ${chartHeight}`}
							role="img"
							aria-label={m.stats_chart_aria({ count: formatNumber(periodSum) })}
							className="h-44 w-full"
							preserveAspectRatio="xMidYMid meet"
							onMouseLeave={() => setHoveredIdx(null)}
						>
							{/* Horizontal reference lines */}
							{[0, 0.5, 1].map((ratio) => {
								const y = padTop + plotHeight * (1 - ratio);
								return (
									<line
										key={ratio}
										x1={0}
										x2={chartWidth}
										y1={y}
										y2={y}
										stroke="var(--border)"
										strokeWidth={1}
										strokeDasharray={ratio === 0 ? undefined : "3 3"}
									/>
								);
							})}

							{visibleData.map((point, idx) => {
								const xCenter = idx * slotWidth + slotWidth / 2;
								const x = xCenter - barWidth / 2;
								const isActive = activeIdx === idx;

								let yCursor = padTop + plotHeight;
								const segments: {
									key: ShareChannel;
									h: number;
									y: number;
									color: string;
								}[] = [];
								for (const ch of CHANNEL_META) {
									if (!enabled[ch.key]) continue;
									const val = point[ch.key];
									if (val <= 0) continue;
									const h = (val / maxTotal) * plotHeight;
									yCursor -= h;
									segments.push({
										key: ch.key,
										h,
										y: yCursor,
										color: ch.colorVar,
									});
								}

								const showLabel = idx % labelEvery === 0 || idx === count - 1;

								return (
									<g
										key={point.month}
										tabIndex={0}
										role="button"
										aria-label={m.stats_month_releases_aria({
											month: formatMonthLabel(point.month),
											count: formatNumber(totals[idx]),
										})}
										className="cursor-pointer outline-none"
										onMouseEnter={() => setHoveredIdx(idx)}
										onFocus={() => setHoveredIdx(idx)}
										onBlur={() => setHoveredIdx(null)}
									>
										<rect
											x={idx * slotWidth}
											y={padTop}
											width={slotWidth}
											height={plotHeight}
											fill={isActive ? "var(--accent)" : "transparent"}
											opacity={isActive ? 0.45 : 0}
										/>
										{segments.map((seg) => (
											<rect
												key={seg.key}
												x={x}
												y={seg.y}
												width={barWidth}
												height={Math.max(seg.h, 1)}
												fill={seg.color}
												opacity={
													hoveredIdx !== null && !isActive ? 0.55 : 1
												}
											/>
										))}
										{showLabel ? (
											<text
												x={xCenter}
												y={chartHeight - 4}
												textAnchor="middle"
												fontSize="10"
												fill="var(--muted-foreground)"
											>
												{point.month.slice(2)}
											</text>
										) : null}
									</g>
								);
							})}
						</svg>
					</div>
				</>
			)}
		</StatsCard>
	);
}
