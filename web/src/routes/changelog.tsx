import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useState } from "react";

import { requireSession } from "@/auth/func";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { SortSelect } from "@/components/sort-select";

import {
	changeLogInfiniteQueryOptions,
	changeLogRouteSearchInput,
	type FetchChangeLogShape,
} from "@/queries/change-log";
import { CHANGELOG_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import { formatDateDisplay } from "@/utils/date";
import {
	CHANGE_LOG_ACTION_ITEMS,
	CHANGE_LOG_SEARCH_TYPE_ITEMS,
	getChangeLogActionLabel,
} from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type {
	ChangeLogAction,
	ChangeLogActionFilter,
	ChangeLogSearchType,
} from "@/types/change-log";

import { useSearchNavigation } from "@/hooks/use-search-navigation";

const ChangeLogFormDialog = lazy(() =>
	import("@/components/changelog/changelog-dialogs").then((m) => ({
		default: m.ChangeLogFormDialog,
	})),
);
const DeleteChangeLogDialog = lazy(() =>
	import("@/components/changelog/changelog-dialogs").then((m) => ({
		default: m.DeleteChangeLogDialog,
	})),
);

export const Route = createFileRoute("/changelog")({
	head: () => ({
		meta: [{ title: "#change-log | Doujin Cafe Indexer" }],
	}),
	validateSearch: changeLogRouteSearchInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		action: search.action,
		sort: search.sort,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(CHANGELOG_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				changeLogInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					action: deps.action,
					sort: deps.sort,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<FetchChangeLogShape["entries"][number] | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<FetchChangeLogShape["entries"][number] | null>(
		null,
	);

	return (
		<PageShell
			current="changelog"
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="bg-accent p-0.5">#change-log</code> index
				</>
			}
			footer={<ServerMetaFooter keys={CHANGELOG_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense
				fallback={
					<div
						role="status"
						aria-live="polite"
						className="py-8 text-center text-sm text-muted-foreground"
					>
						Loading...
					</div>
				}
			>
				<Results
					isAdmin={isAdmin}
					onEdit={(item) => setEditTarget(item)}
					onDelete={(item) => setDeleteTarget(item)}
				/>
			</Suspense>

			{isAdmin && (createOpen || editTarget !== null) && (
				<Suspense fallback={null}>
					<ChangeLogFormDialog
						open
						entry={editTarget}
						onClose={() => {
							setCreateOpen(false);
							setEditTarget(null);
						}}
					/>
				</Suspense>
			)}

			{isAdmin && deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteChangeLogDialog
						entry={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const { search, searchType, action, sort } = Route.useSearch({
		select: ({ search, searchType, action, sort }) => ({
			search,
			searchType,
			action,
			sort,
		}),
	});

	const isFts = searchType === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/changelog",
		debouncerKey: "HandleChangeLogSearchChange",
		buildPreloadSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			action,
			sort,
		}),
		buildNavigateSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			action,
			sort,
		}),
	});

	return (
		<SearchBar
			onSubmit={handleSubmit}
			className={cn(
				"items-center gap-1",
				isAdmin
					? "grid-cols-[7rem_1fr_auto] md:grid-cols-[7rem_1fr_7rem_9.5rem_auto]"
					: "grid-cols-[7rem_1fr] md:grid-cols-[7rem_1fr_7rem_9.5rem]",
			)}
		>
			<FilterSelect<ChangeLogSearchType>
				name="searchType"
				items={CHANGE_LOG_SEARCH_TYPE_ITEMS}
				value={searchType}
				ariaLabel="Search type"
				placeholder="Query"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType: value,
						action,
						sort,
					});
				}}
			/>

			<SearchInput
				id="changelog-search-input"
				label="Search changelog entries"
				inputRef={inputRef}
				placeholder="Search changelog..."
				defaultValue={search}
				className={cn("md:col-span-1", isAdmin ? "col-span-2" : "col-span-1")}
				onChange={(value) => queueSearchPreload.maybeExecute(value)}
			/>

			<FilterSelect<ChangeLogActionFilter>
				name="action"
				items={CHANGE_LOG_ACTION_ITEMS}
				value={action}
				ariaLabel="Action filter"
				placeholder="Action"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType,
						action: value,
						sort,
					});
				}}
			/>

			<SortSelect
				value={effectiveSort}
				showRelevance={isFts}
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType,
						action,
						sort: value,
					});
				}}
			/>

			{isAdmin && (
				<Button
					type="button"
					size="icon"
					aria-label="Add changelog entry"
					title="Add changelog entry"
					onClick={onOpenCreate}
				>
					<span className="iconify lucide--plus" aria-hidden="true" />
				</Button>
			)}
		</SearchBar>
	);
}

function Results({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (item: FetchChangeLogShape["entries"][number]) => void;
	onDelete: (item: FetchChangeLogShape["entries"][number]) => void;
}) {
	const { search, searchType, action, sort } = Route.useSearch({
		select: ({ search, searchType, action, sort }) => ({
			search,
			searchType,
			action,
			sort,
		}),
	});

	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		changeLogInfiniteQueryOptions({ search, searchType, action, sort }),
	);

	const entries = data.pages.flatMap((p) => p.entries);

	return (
		<InfiniteResultsSection
			isEmpty={entries.length === 0}
			emptyMessage="No changelog entries found"
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{entries.map((item, index) => (
				<ChangeLogCard
					key={item.id}
					item={item}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onEdit={() => onEdit(item)}
					onDelete={() => onDelete(item)}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function getActionBadgeVariant(action: ChangeLogAction): "secondary" | "destructive" | "outline" {
	switch (action) {
		case "added":
			return "secondary";
		case "removed":
			return "destructive";
		default:
			return "outline";
	}
}

function ChangeLogCard({
	item,
	deferred,
	isAdmin,
	onEdit,
	onDelete,
}: {
	item: FetchChangeLogShape["entries"][number];
	deferred?: boolean;
	isAdmin: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const created = formatDateDisplay(item.createdAt);

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-1.5">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<Badge variant={getActionBadgeVariant(item.action)} className="cursor-default">
						{getChangeLogActionLabel(item.action)}
					</Badge>

					{item.circleName && (
						<h2 className="font-medium">
							{item.circle ? (
								<Link
									to="/"
									search={{ search: item.circle.name, searchType: "circle" }}
									className="underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground"
								>
									{item.circleName}
								</Link>
							) : (
								item.circleName
							)}
						</h2>
					)}

					{created.label && (
						<time dateTime={created.iso} className="text-xs text-muted-foreground">
							{created.label}
						</time>
					)}
				</div>

				{isAdmin && (
					<div className="flex shrink-0 items-center gap-1">
						<AdminCardActions
							onEdit={onEdit}
							editLabel={`Edit changelog entry ${item.id}`}
							onDelete={onDelete}
							deleteLabel={`Delete changelog entry ${item.id}`}
						/>
					</div>
				)}
			</div>

			{item.releases.length > 0 && (
				<ul className="space-y-1 pl-2 text-xs text-muted-foreground sm:space-y-0.5 sm:text-sm">
					{item.releases.map((rel, idx) => (
						<li key={`${item.id}-${idx}`}>{rel}</li>
					))}
				</ul>
			)}

			{item.previousFormat && (
				<p className="mt-1.5 text-xs text-muted-foreground">prev: {item.previousFormat}</p>
			)}

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}
		</ResultListItem>
	);
}
