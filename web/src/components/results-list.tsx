import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/empty";

import type { ReactNode } from "react";

type InfiniteResultsSectionProps = {
	id?: string;
	isEmpty: boolean;
	emptyMessage?: string;
	emptyDescription?: string | null;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	onFetchNextPage: () => void;
	listClassName?: string;
	children: ReactNode;
};

export function InfiniteResultsSection({
	id = "results",
	isEmpty,
	emptyMessage,
	emptyDescription,
	hasNextPage,
	isFetchingNextPage,
	onFetchNextPage,
	listClassName,
	children,
}: InfiniteResultsSectionProps) {
	const resolvedDescription =
		emptyDescription === undefined ? m.common_empty_filter_hint() : emptyDescription;

	return (
		<section id={id} tabIndex={-1} className="mt-1 flex flex-col gap-2">
			{isEmpty && !hasNextPage ? (
				<Empty className="border border-dashed border-border py-10">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<span className="iconify lucide--search-x" aria-hidden="true" />
						</EmptyMedia>
						<EmptyTitle>{emptyMessage ?? m.common_no_more_results()}</EmptyTitle>
						{resolvedDescription && (
							<EmptyDescription>{resolvedDescription}</EmptyDescription>
						)}
					</EmptyHeader>
				</Empty>
			) : (
				<>
					{!isEmpty && (
						<ul
							className={
								listClassName ?? "overflow-hidden rounded-md border border-border"
							}
						>
							{children}
						</ul>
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
								{m.common_no_more_results()}
							</span>
						)}
					</section>
				</>
			)}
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
