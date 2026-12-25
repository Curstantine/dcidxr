import { cn } from "cn";

import { m } from "@/paraglide/messages";

import type { ReactNode } from "react";

export type KpiItem = {
	label: string;
	value: string;
	sub?: string;
	icon?: string;
};

export function KpiStrip({ items }: { items: readonly KpiItem[] }) {
	return (
		<section
			aria-label={m.stats_key_metrics_aria()}
			className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
		>
			{items.map((item) => (
				<div
					key={item.label}
					className="flex flex-col gap-1 rounded-md border border-border bg-card px-3 py-2.5"
				>
					<div className="flex items-center gap-1.5 text-[0.7rem] text-muted-foreground">
						{item.icon ? (
							<span
								className={cn("iconify size-3 shrink-0", item.icon)}
								aria-hidden="true"
							/>
						) : null}
						<span className="truncate">{item.label}</span>
					</div>
					<div className="text-lg font-medium tracking-tight text-foreground tabular-nums">
						{item.value}
					</div>
					{item.sub ? (
						<div className="truncate text-[0.7rem] text-muted-foreground tabular-nums">
							{item.sub}
						</div>
					) : null}
				</div>
			))}
		</section>
	);
}

export function StatsCard({
	id,
	title,
	description,
	actions,
	className,
	children,
}: {
	id?: string;
	title: string;
	description?: string;
	actions?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	const headingId = id ? `${id}-heading` : undefined;

	return (
		<section
			id={id}
			aria-labelledby={headingId}
			className={cn(
				"flex flex-col gap-3 rounded-md border border-border bg-card p-3",
				className,
			)}
		>
			<header className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<h2 id={headingId} className="text-sm font-medium text-foreground">
						{title}
					</h2>
					{description ? (
						<p className="text-xs text-muted-foreground">{description}</p>
					) : null}
				</div>
				{actions ? (
					<div className="flex shrink-0 items-center gap-1.5">{actions}</div>
				) : null}
			</header>
			{children}
		</section>
	);
}
