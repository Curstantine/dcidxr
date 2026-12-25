import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";

import type { ReactNode } from "react";

type InfiniteResultsSectionProps = {
	id?: string;
	isEmpty: boolean;
	emptyMessage?: string;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	onFetchNextPage: () => void;
	children: ReactNode;
};

export function InfiniteResultsSection({
	id = "results",
	isEmpty,
	emptyMessage,
	hasNextPage,
	isFetchingNextPage,
	onFetchNextPage,
	children,
}: InfiniteResultsSectionProps) {
	return (
		<section id={id} tabIndex={-1} className="mt-1 flex flex-col gap-2">
			{!isEmpty && (
				<ul className="overflow-hidden rounded-md border border-border">{children}</ul>
			)}

			<section className="mt-2 flex justify-center">
				{hasNextPage ? (
					<Button
						type="button"
						variant="outline"
						size="lg"
						onClick={onFetchNextPage}
						disabled={isFetchingNextPage}
					>
						{isFetchingNextPage ? m.common_loading() : m.common_show_more()}
					</Button>
				) : (
					<span className="text-sm text-muted-foreground">
						{isEmpty
							? (emptyMessage ?? m.common_no_more_results())
							: m.common_no_more_results()}
					</span>
				)}
			</section>
		</section>
	);
}

export function ResultsFallback() {
	return (
		<div
			role="status"
			aria-live="polite"
			className="py-8 text-center text-sm text-muted-foreground"
		>
			{m.common_loading()}
		</div>
	);
}

export function ResultListItem({
	deferred,
	className,
	children,
}: {
	deferred?: boolean;
	className?: string;
	children: ReactNode;
}) {
	return (
		<li
			className={cn(
				"flex flex-col border-b p-2 last:border-b-0",
				deferred && "circle-item-deferred",
				className,
			)}
		>
			{children}
		</li>
	);
}

export function ResultCardHeader({
	children,
	actions,
}: {
	children: ReactNode;
	actions?: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-start justify-between gap-2 pb-1">
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
			{actions && <div className="flex shrink-0 flex-wrap items-center gap-1">{actions}</div>}
		</div>
	);
}
