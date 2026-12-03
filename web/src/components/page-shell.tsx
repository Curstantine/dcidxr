import { useSuspenseQuery } from "@tanstack/react-query";
import { LucideGitBranch } from "lucide-react";

import { SiteNav, type SiteNavCurrent } from "@/components/site-nav";
import {
	StatusAnnouncementBanner,
	StatusAnnouncementTrigger,
} from "@/components/status-announcement";

import { serverMetaQueryOptions } from "@/queries/meta";

import { getServerMetaLabel } from "@/utils/grammar";

import type { ServerMetaKey } from "@/types/meta";
import type { ReactNode } from "react";

type PageShellProps = {
	current: SiteNavCurrent;
	title: ReactNode;
	isAdmin?: boolean;
	skipTo?: string;
	skipLabel?: string;
	footer?: ReactNode;
	footerActions?: ReactNode;
	children: ReactNode;
};

export function PageShell({
	current,
	title,
	isAdmin,
	skipTo = "#results",
	skipLabel = "Skip to results",
	footer,
	footerActions,
	children,
}: PageShellProps) {
	return (
		<main className="mx-auto max-w-4xl px-2">
			<a
				href={skipTo}
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring"
			>
				{skipLabel}
			</a>
			<SiteNav current={current} isAdmin={isAdmin} title={title} />
			<StatusAnnouncementBanner className="mt-2" />

			{children}

			<footer className="mt-8 flex flex-wrap items-center justify-end gap-4 border-t border-border py-4 text-sm">
				{footer}

				<div className="flex-1" />
				{footerActions}
				{isAdmin && <StatusAnnouncementTrigger />}
				<a
					href={import.meta.env.VITE_SOURCE_URL}
					target="_blank"
					rel="noopener noreferrer"
					aria-label="Source"
				>
					<LucideGitBranch className="size-4" />
				</a>
			</footer>
		</main>
	);
}

export function ServerMetaFooter({ keys }: { keys: readonly ServerMetaKey[] }) {
	const { data } = useSuspenseQuery(serverMetaQueryOptions(keys));

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">Metadata</h2>
			{data.map(({ key, value }) => (
				<span key={key} className="text-xs text-muted-foreground">
					{getServerMetaLabel(key)}: {value}
				</span>
			))}
		</section>
	);
}
