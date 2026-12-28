import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, Suspense } from "react";

import { m } from "@/paraglide/messages";

import { FontSelector } from "@/components/font-selector";
import { LocaleSelector } from "@/components/locale-selector";
import { SiteNav, type SiteNavCurrent } from "@/components/site-nav";
import { StatusAnnouncementBanner } from "@/components/status-announcement";
import { ThemeSelector } from "@/components/theme-selector";
import { Toggle } from "@/components/toggle";

import { serverMetaQueryOptions } from "@/queries/meta";

import { getServerMetaLabel } from "@/utils/grammar";

import type { ServerMetaKey } from "@/types/meta";

import { useShowCovers } from "@/hooks/use-show-covers";

type PageShellProps = {
	current?: SiteNavCurrent;
	title: ReactNode;
	isAdmin?: boolean;
	canAccessCollections?: boolean;
	skipTo?: string;
	skipLabel?: string;
	footer?: ReactNode;
	children: ReactNode;
};

export function PageShell({
	current,
	title,
	isAdmin,
	canAccessCollections,
	skipTo = "#results",
	skipLabel,
	footer,
	children,
}: PageShellProps) {
	const [showCovers, setShowCovers] = useShowCovers();
	const hideCovers = !showCovers;

	return (
		<div className="mx-auto max-w-4xl px-2">
			<a
				href={skipTo}
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-1 focus:ring-ring/50"
			>
				{skipLabel ?? m.nav_skip_results()}
			</a>
			<SiteNav
				current={current}
				isAdmin={isAdmin}
				canAccessCollections={canAccessCollections}
				title={title}
			/>

			<main id="main-content">
				<StatusAnnouncementBanner className="mt-1" />
				{children}
			</main>

			<footer className="mt-8 flex flex-wrap items-center justify-end gap-4 border-t border-border py-4 text-sm">
				{footer ? <Suspense fallback={null}>{footer}</Suspense> : null}

				<div className="flex-1" />
				<div className="flex flex-col items-end gap-4">
					<div className="flex flex-wrap items-center justify-end gap-2">
						<Toggle
							variant="outline"
							size="sm"
							title={m.common_hide_covers()}
							aria-label={m.common_hide_covers()}
							pressed={hideCovers}
							onPressedChange={(pressed) => setShowCovers(!pressed)}
						>
							<span className="iconify lucide--image-off" aria-hidden="true" />
							<span>{m.common_hide_covers()}</span>
						</Toggle>
						<LocaleSelector />
						<FontSelector />
						<ThemeSelector />
					</div>
					<div className="flex items-center gap-4">
						<Link
							to="/stats"
							className="text-xs text-muted-foreground transition-colors hover:text-foreground"
						>
							{m.nav_stats()}
						</Link>
						<Link
							to="/legal"
							className="text-xs text-muted-foreground transition-colors hover:text-foreground"
						>
							{m.nav_legal()}
						</Link>
						<a
							href={import.meta.env.VITE_SOURCE_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="text-xs text-muted-foreground transition-colors hover:text-foreground"
						>
							{m.nav_source()}
						</a>
					</div>
				</div>
			</footer>
		</div>
	);
}

export function ServerMetaFooter({ keys }: { keys: readonly ServerMetaKey[] }) {
	const { data } = useSuspenseQuery(serverMetaQueryOptions(keys));

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">{m.common_metadata()}</h2>
			{data.map(({ key, value }) => (
				<span key={key} className="text-xs text-muted-foreground">
					{getServerMetaLabel(key)}: {value}
				</span>
			))}
		</section>
	);
}
