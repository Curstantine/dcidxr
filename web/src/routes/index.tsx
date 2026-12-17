import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useState } from "react";

import { requireSession } from "@/auth/func";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { CopyLinksButton, InfoLinksRow } from "@/components/sharing/release-card-parts";
import { SortSelect } from "@/components/sort-select";
import { StatusIndicator } from "@/components/status-indicator";
import { Toggle } from "@/components/toggle";

import {
	circlesInfiniteQueryOptions,
	circlesRouteSearchInput,
	type FetchCirclesShape,
} from "@/queries/circle";
import { COLLECTIONS_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import { SEARCH_TYPE_ITEMS } from "@/utils/grammar";

import type { SearchType } from "@/types/circle";

import { useSearchNavigation } from "@/hooks/use-search-navigation";

const CircleFormDialog = lazy(() =>
	import("@/components/collections/circle-dialogs").then((m) => ({
		default: m.CircleFormDialog,
	})),
);
const DeleteCircleDialog = lazy(() =>
	import("@/components/collections/circle-dialogs").then((m) => ({
		default: m.DeleteCircleDialog,
	})),
);

export const Route = createFileRoute("/")({
	validateSearch: circlesRouteSearchInput,
	head: () => ({
		meta: [{ title: "#collections | Doujin Cafe Indexer" }],
	}),
	loaderDeps: ({ search }) => search,
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(COLLECTIONS_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				circlesInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					includeTracks: deps.includeTracks,
					circleId: deps.circleId,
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
	const [editCircleId, setEditCircleId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

	return (
		<PageShell
			current="index"
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="bg-accent p-0.5">#collections</code> index
				</>
			}
			footer={<ServerMetaFooter keys={COLLECTIONS_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<ResultsFallback />}>
				<Results
					isAdmin={isAdmin}
					onEdit={(id) => setEditCircleId(id)}
					onDelete={(circle) => setDeleteTarget(circle)}
				/>
			</Suspense>

			{isAdmin && (createOpen || editCircleId !== null) && (
				<Suspense fallback={null}>
					<CircleFormDialog
						open
						circleId={editCircleId}
						onClose={() => {
							setCreateOpen(false);
							setEditCircleId(null);
						}}
					/>
				</Suspense>
			)}

			{isAdmin && deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteCircleDialog
						circle={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const { search, searchType, includeTracks, circleId, sort } = Route.useSearch();

	const isFts = searchType === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/",
		debouncerKey: "HandleSearchChange",
		currentSearch: { search, searchType, includeTracks, circleId, sort },
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-[7rem_1fr_1fr_auto] md:grid-cols-[7rem_1fr_9.5rem_auto_auto]"
						: "grid-cols-[7rem_1fr_1fr] md:grid-cols-[7rem_1fr_9.5rem_auto]",
				)}
			>
				<FilterSelect<SearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<SearchInput
					id="search-input"
					label="Search"
					inputRef={inputRef}
					placeholder="Search..."
					defaultValue={search}
					className={cn(
						"order-998 md:col-span-1 md:order-[unset]",
						isAdmin ? "col-span-3" : "col-span-full",
					)}
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={isFts}
					onValueChange={(value) => navigateWithSearch({ sort: value })}
				/>

				<Toggle
					variant="outline"
					title="Include tracks"
					pressed={includeTracks}
					className={isAdmin ? "col-span-2 md:col-span-1" : undefined}
					onPressedChange={(p) => navigateWithSearch({ includeTracks: p })}
				>
					<span className="iconify lucide--music-2" aria-hidden="true" />
					Include tracks
				</Toggle>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label="Add circle"
						title="Add circle"
						className="order-last"
						onClick={onOpenCreate}
					>
						<span className="iconify lucide--plus" aria-hidden="true" />
					</Button>
				)}
			</SearchBar>

			{circleId !== undefined && (
				<ActiveFilterBanner
					message={`Filtered to circle ID ${circleId}`}
					clearTo="/"
					clearSearch={{
						search,
						searchType,
						includeTracks,
						circleId: undefined,
						sort,
					}}
					clearLabel="Clear filter"
				/>
			)}
		</>
	);
}

function Results({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (id: number) => void;
	onDelete: (circle: { id: number; name: string }) => void;
}) {
	const { search, searchType, includeTracks, circleId, sort } = Route.useSearch();
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		circlesInfiniteQueryOptions({ search, searchType, includeTracks, circleId, sort }),
	);

	const circles = data.pages.flatMap((p) => p.circles);

	return (
		<InfiniteResultsSection
			isEmpty={circles.length === 0}
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{circles.map((circle, index) => (
				<CircleLine
					key={circle.id}
					id={circle.id}
					name={circle.name}
					status={circle.status}
					statusText={circle.statusText}
					megaLinks={circle.megaLinks}
					infoLinks={circle.infoLinks}
					hasMissing={circle.hasMissing}
					releases={circle.releases}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onEdit={() => onEdit(circle.id)}
					onDelete={() => onDelete({ id: circle.id, name: circle.name })}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function CircleLine({
	id,
	name,
	status,
	statusText,
	releases,
	megaLinks,
	infoLinks,
	hasMissing,
	deferred,
	isAdmin,
	onEdit,
	onDelete,
}: FetchCirclesShape["circles"][number] & {
	deferred?: boolean;
	isAdmin: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">{name}</h2>
					<StatusIndicator status={status} statusText={statusText} />
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{hasMissing && (
						<Button
							size="sm"
							variant="link"
							nativeButton={false}
							render={<Link to="/missing" search={{ circleId: id }} />}
						>
							Missing
						</Button>
					)}
					<CopyLinksButton
						urls={megaLinks}
						successMessage="Copied all links to clipboard"
					/>
					{isAdmin && (
						<AdminCardActions
							onEdit={onEdit}
							editLabel={`Edit ${name}`}
							onDelete={onDelete}
							deleteLabel={`Delete ${name}`}
						/>
					)}
				</div>
			</div>
			<ul className="space-y-3 text-xs text-muted-foreground sm:space-y-0 sm:text-sm">
				{releases.map((release) => (
					<ReleaseLine key={release.id} release={release} />
				))}
			</ul>
			<InfoLinksRow links={infoLinks} className="mt-2" />
		</ResultListItem>
	);
}

function ReleaseLine({
	release,
}: {
	release: FetchCirclesShape["circles"][number]["releases"][number];
}) {
	const tracks = release.tracks;

	return (
		<li className="flex flex-col gap-y-1 py-1">
			<a href={release.megaLink} target="_blank" rel="noopener noreferrer">
				{release.name}
			</a>
			{tracks && tracks.length > 0 && (
				<ul className="space-y-0.5 pl-4">
					{tracks.map((track) => (
						<li key={track.id} className="text-muted-foreground">
							{track.name}
						</li>
					))}
				</ul>
			)}
		</li>
	);
}
