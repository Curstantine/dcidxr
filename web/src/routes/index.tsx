import {
	type InfiniteData,
	noop,
	useMutation,
	useQueryClient,
	useSuspenseInfiniteQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useState } from "react";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { CopyLinksButton, InfoLinksRow } from "@/components/sharing/release-card-parts";
import { SortSelect } from "@/components/sort-select";
import { StatusIndicator } from "@/components/status-indicator";
import { toast } from "@/components/toast";
import { Toggle } from "@/components/toggle";

import {
	circlesInfiniteQueryOptions,
	circlesRouteSearchInput,
	type FetchCirclesShape,
} from "@/queries/circle";
import { toggleFavoriteCircle } from "@/queries/favorites";
import { COLLECTIONS_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import { getSearchTypeItems } from "@/utils/grammar";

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
		meta: [{ title: m.meta_title_collections() }],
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
					favoritesOnly: deps.favoritesOnly,
					circleId: deps.circleId,
					sort: deps.sort,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireCollectionsAccess,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections } = Route.useRouteContext();
	const search = Route.useSearch();
	const [createOpen, setCreateOpen] = useState(false);
	const [editCircleId, setEditCircleId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

	return (
		<PageShell
			current="index"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.collections_title()}
			footer={<ServerMetaFooter keys={COLLECTIONS_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<ResultsFallback />}>
				<Results
					// Reset expansion state whenever the route search or filters change.
					key={JSON.stringify(search)}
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
	const { search, searchType, includeTracks, favoritesOnly, circleId, sort } = Route.useSearch();

	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/",
		debouncerKey: "HandleSearchChange",
		currentSearch: { search, searchType, includeTracks, favoritesOnly, circleId, sort },
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-[7rem_1fr_auto_auto] md:grid-cols-[7rem_1fr_9.5rem_auto_auto_auto]"
						: "grid-cols-[7rem_1fr_auto_auto] md:grid-cols-[7rem_1fr_9.5rem_auto_auto]",
				)}
			>
				<FilterSelect<SearchType>
					name="searchType"
					items={getSearchTypeItems()}
					value={searchType}
					ariaLabel={m.common_search_type()}
					placeholder={m.common_query()}
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<SearchInput
					id="search-input"
					label={m.common_search()}
					inputRef={inputRef}
					placeholder={m.collections_search_placeholder()}
					defaultValue={search}
					className={cn(
						"order-998 md:col-span-1 md:order-[unset]",
						isAdmin ? "col-span-3" : "col-span-full",
					)}
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={hasSearch}
					onValueChange={(value) => navigateWithSearch({ sort: value })}
				/>

				<Toggle
					variant="outline"
					title={m.collections_include_tracks()}
					aria-label={m.collections_include_tracks()}
					pressed={includeTracks}
					onPressedChange={(p) => navigateWithSearch({ includeTracks: p })}
				>
					<span className="iconify lucide--music-2" aria-hidden="true" />
					<span className="hidden sm:inline">{m.collections_tracks_short()}</span>
				</Toggle>

				<Toggle
					variant="outline"
					title={m.collections_favorites_only_title()}
					aria-label={m.collections_favorites_only_aria()}
					pressed={favoritesOnly}
					onPressedChange={(p) => navigateWithSearch({ favoritesOnly: p })}
				>
					<span
						className={cn(
							"iconify lucide--star",
							favoritesOnly && "text-amber-500 dark:text-amber-400",
						)}
						aria-hidden="true"
					/>
					<span className="hidden sm:inline">{m.collections_favorites_short()}</span>
				</Toggle>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label={m.collections_add_circle()}
						title={m.collections_add_circle()}
						className="order-last"
						onClick={onOpenCreate}
					>
						<span className="iconify lucide--plus" aria-hidden="true" />
					</Button>
				)}
			</SearchBar>

			{circleId !== undefined && (
				<ActiveFilterBanner
					message={m.collections_filtered_circle({ id: circleId })}
					clearTo="/"
					clearSearch={{
						search,
						searchType,
						includeTracks,
						favoritesOnly,
						circleId: undefined,
						sort,
					}}
					clearLabel={m.common_clear_filter()}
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
	const queryClient = useQueryClient();
	const { search, searchType, includeTracks, favoritesOnly, circleId, sort } = Route.useSearch();
	// Default collapsed: plain listings; Default expanded: filtered or searched listings.
	const shouldExpandByDefault = Boolean(
		search?.trim() || includeTracks || favoritesOnly || circleId !== undefined,
	);
	const [expandedCircleIds, setExpandedCircleIds] = useState<Set<number>>(new Set());
	const [collapsedCircleIds, setCollapsedCircleIds] = useState<Set<number>>(new Set());
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		circlesInfiniteQueryOptions({
			search,
			searchType,
			includeTracks,
			favoritesOnly,
			circleId,
			sort,
		}),
	);

	const favoriteMutation = useMutation({
		mutationFn: (vars: { circleId: number; favorited: boolean; circleName: string }) =>
			toggleFavoriteCircle({
				data: { circleId: vars.circleId, favorited: vars.favorited },
			}),
		onMutate: async ({ circleId: targetId, favorited }) => {
			await queryClient.cancelQueries({ queryKey: ["circles"] });
			const previous = queryClient.getQueriesData<InfiniteData<FetchCirclesShape>>({
				queryKey: ["circles"],
			});

			queryClient.setQueriesData<InfiniteData<FetchCirclesShape>>(
				{ queryKey: ["circles"] },
				(old) => {
					if (!old) return old;
					return {
						...old,
						pages: old.pages.map((page) => ({
							...page,
							circles: page.circles.map((c) =>
								c.id === targetId ? { ...c, isFavorited: favorited } : c,
							),
						})),
					};
				},
			);

			return { previous };
		},
		onError: (err, _vars, ctx) => {
			if (ctx?.previous) {
				for (const [key, value] of ctx.previous) {
					queryClient.setQueryData(key, value);
				}
			}
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.collections_favorite_update_error(),
			});
		},
		onSuccess: (_res, vars) => {
			void queryClient.invalidateQueries({ queryKey: ["favoriteCount"] });
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
			if (favoritesOnly && !vars.favorited) {
				void queryClient.invalidateQueries({ queryKey: ["circles"] });
			}
		},
	});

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
					isFavorited={circle.isFavorited}
					releases={circle.releases}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onToggleFavorite={() =>
						favoriteMutation.mutate({
							circleId: circle.id,
							favorited: !circle.isFavorited,
							circleName: circle.name,
						})
					}
					expanded={
						shouldExpandByDefault
							? !collapsedCircleIds.has(circle.id)
							: expandedCircleIds.has(circle.id)
					}
					onToggle={() => {
						if (shouldExpandByDefault) {
							setCollapsedCircleIds((current) => {
								const next = new Set(current);
								if (next.has(circle.id)) {
									next.delete(circle.id);
								} else {
									next.add(circle.id);
								}
								return next;
							});
							return;
						}
						setExpandedCircleIds((current) => {
							const next = new Set(current);
							if (next.has(circle.id)) {
								next.delete(circle.id);
							} else {
								next.add(circle.id);
							}
							return next;
						});
					}}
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
	isFavorited,
	deferred,
	isAdmin,
	onToggleFavorite,
	expanded,
	onToggle,
	onEdit,
	onDelete,
}: FetchCirclesShape["circles"][number] & {
	deferred?: boolean;
	isAdmin: boolean;
	onToggleFavorite: () => void;
	expanded: boolean;
	onToggle: () => void;
	onEdit: () => void;
	onDelete: () => void;
}) {
	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">
						{releases.length > 0 || infoLinks.length > 0 ? (
							<button
								type="button"
								aria-expanded={expanded}
								className="inline-flex min-h-6 items-center gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
								onClick={onToggle}
							>
								<span>{name}</span>
								<span
									className={cn(
										"iconify size-4 shrink-0 lucide--chevron-right",
										expanded && "rotate-90",
									)}
									aria-hidden="true"
								/>
							</button>
						) : (
							name
						)}
					</h2>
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
							{m.nav_missing()}
						</Button>
					)}
					<Button
						type="button"
						size="icon-sm"
						variant="ghost"
						aria-pressed={isFavorited}
						aria-label={
							isFavorited
								? m.collections_favorite_remove_aria({ name })
								: m.collections_favorite_add_aria({ name })
						}
						title={
							isFavorited
								? m.collections_favorited_title()
								: m.collections_favorite_title()
						}
						onClick={onToggleFavorite}
						className={cn(
							isFavorited
								? "text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						<span className="iconify size-3.5 lucide--star" aria-hidden="true" />
					</Button>
					<CopyLinksButton
						urls={megaLinks}
						successMessage={m.common_copied_all_links()}
					/>
					{isAdmin && (
						<AdminCardActions
							onEdit={onEdit}
							editLabel={m.common_edit_item({ name })}
							onDelete={onDelete}
							deleteLabel={m.common_delete_item({ name })}
						/>
					)}
				</div>
			</div>
			<div hidden={!expanded}>
				<ul className="space-y-3 text-xs text-muted-foreground sm:space-y-0 sm:text-sm">
					{releases.map((release) => (
						<ReleaseLine key={release.id} release={release} />
					))}
				</ul>
				<InfoLinksRow links={infoLinks} className="mt-2" />
			</div>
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
