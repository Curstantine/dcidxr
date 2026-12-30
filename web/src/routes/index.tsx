import {
	type InfiniteData,
	noop,
	useMutation,
	useQueryClient,
	useSuspenseInfiniteQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useId, useState } from "react";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { ReleaseLine } from "@/components/collections/release-line";
import { Empty, EmptyMedia } from "@/components/empty";
import { FilterSelect } from "@/components/filter-select";
import { LayoutToggle } from "@/components/layout-toggle";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import {
	CopyLinksButton,
	InfoLinksRow,
	ReleaseCoverThumbnail,
} from "@/components/sharing/release-card-parts";
import { SortSelect } from "@/components/sort-select";
import { StatusIndicator } from "@/components/status-indicator";
import { toast } from "@/components/toast";
import { Toggle } from "@/components/toggle";
import { TooltipProvider } from "@/components/tooltip";

import {
	circlesInfiniteQueryOptions,
	circlesRouteSearchInput,
	collectionReleasesInfiniteQueryOptions,
	type FetchCirclesShape,
	type FetchCollectionReleasesShape,
} from "@/queries/circle";
import { toggleFavoriteCircle } from "@/queries/favorites";
import { COLLECTIONS_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import { copyToClipboard } from "@/utils/clipboard";
import { getSearchTypeItems } from "@/utils/grammar";

import type { CollectionsLayout, SearchType } from "@/types/circle";

import { useCollectionsLayout } from "@/hooks/use-collections-layout";
import { useExpandableEntries } from "@/hooks/use-expandable-entries";
import { useSearchNavigation } from "@/hooks/use-search-navigation";
import { useShowCovers } from "@/hooks/use-show-covers";

const ImageLightbox = lazy(() =>
	import("@/components/image-lightbox").then((m) => ({
		default: m.ImageLightbox,
	})),
);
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
	const [layout, setLayout] = useCollectionsLayout();
	const [showCovers] = useShowCovers();
	const [createOpen, setCreateOpen] = useState(false);
	const [editCircleId, setEditCircleId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);

	const handleOpenLightbox = (images: string[], title: string) => {
		setLightbox({ title, images, index: 0 });
	};

	return (
		<PageShell
			current="index"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.collections_title()}
			footer={<ServerMetaFooter keys={COLLECTIONS_META_KEYS} />}
		>
			<TooltipProvider delay={250}>
				<Form
					isAdmin={isAdmin}
					layout={layout}
					onLayoutChange={setLayout}
					onOpenCreate={() => setCreateOpen(true)}
				/>

				<Suspense fallback={<ResultsFallback />}>
					{layout === "grid" ? (
						<GridResults
							isAdmin={isAdmin}
							showCovers={showCovers}
							onEdit={(id) => setEditCircleId(id)}
							onDelete={(circle) => setDeleteTarget(circle)}
							onOpenLightbox={handleOpenLightbox}
						/>
					) : (
						<TreeResults
							isAdmin={isAdmin}
							onEdit={(id) => setEditCircleId(id)}
							onDelete={(circle) => setDeleteTarget(circle)}
						/>
					)}
				</Suspense>
			</TooltipProvider>

			{lightbox !== null && (
				<Suspense fallback={null}>
					<ImageLightbox
						open
						title={lightbox.title}
						images={lightbox.images}
						index={lightbox.index}
						onIndexChange={(nextIndex) =>
							setLightbox((prev) => (prev ? { ...prev, index: nextIndex } : null))
						}
						onClose={() => setLightbox(null)}
					/>
				</Suspense>
			)}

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

function Form({
	isAdmin,
	layout,
	onLayoutChange,
	onOpenCreate,
}: {
	isAdmin: boolean;
	layout: CollectionsLayout;
	onLayoutChange: (next: CollectionsLayout) => void;
	onOpenCreate: () => void;
}) {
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
				className="grid-cols-[7rem_1fr_auto_auto] items-center gap-1 md:grid-cols-[7rem_1fr_9.5rem_auto_auto_auto]"
			>
				<FilterSelect<SearchType>
					name="searchType"
					items={getSearchTypeItems()}
					value={searchType}
					ariaLabel={m.common_search_type()}
					placeholder={m.common_query()}
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<div className="order-998 col-span-full flex items-center gap-1 md:contents">
					<SearchInput
						id="search-input"
						label={m.common_search()}
						inputRef={inputRef}
						placeholder={m.collections_search_placeholder()}
						defaultValue={search}
						className="flex-1 md:order-[unset]"
						onChange={(value) => queueSearchPreload.maybeExecute(value)}
					/>

					<div className="flex shrink-0 items-center gap-1 md:order-last">
						<LayoutToggle<CollectionsLayout>
							value={layout}
							ariaLabel={m.collections_layout_aria()}
							options={[
								{
									value: "tree",
									label: m.collections_layout_tree(),
									icon: "lucide--list-tree",
								},
								{
									value: "grid",
									label: m.collections_layout_grid(),
									icon: "lucide--layout-grid",
								},
							]}
							onValueChange={onLayoutChange}
						/>

						{isAdmin && (
							<Button
								type="button"
								size="icon"
								aria-label={m.collections_add_circle()}
								title={m.collections_add_circle()}
								onClick={onOpenCreate}
							>
								<span className="iconify lucide--plus" aria-hidden="true" />
							</Button>
						)}
					</div>
				</div>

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

function useFavoriteCircleMutation(favoritesOnly: boolean) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: (vars: { circleId: number; favorited: boolean }) =>
			toggleFavoriteCircle({
				data: { circleId: vars.circleId, favorited: vars.favorited },
			}),
		onMutate: async ({ circleId: targetId, favorited }) => {
			await Promise.all([
				queryClient.cancelQueries({ queryKey: ["circles"] }),
				queryClient.cancelQueries({ queryKey: ["collectionReleases"] }),
			]);
			const previousCircles = queryClient.getQueriesData<InfiniteData<FetchCirclesShape>>({
				queryKey: ["circles"],
			});
			const previousReleases = queryClient.getQueriesData<
				InfiniteData<FetchCollectionReleasesShape>
			>({
				queryKey: ["collectionReleases"],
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

			queryClient.setQueriesData<InfiniteData<FetchCollectionReleasesShape>>(
				{ queryKey: ["collectionReleases"] },
				(old) => {
					if (!old) return old;
					return {
						...old,
						pages: old.pages.map((page) => ({
							...page,
							releases: page.releases.map((r) =>
								r.circleId === targetId ? { ...r, isFavorited: favorited } : r,
							),
						})),
					};
				},
			);

			return { previousCircles, previousReleases };
		},
		onError: (err, _vars, ctx) => {
			if (ctx?.previousCircles) {
				for (const [key, value] of ctx.previousCircles) {
					queryClient.setQueryData(key, value);
				}
			}
			if (ctx?.previousReleases) {
				for (const [key, value] of ctx.previousReleases) {
					queryClient.setQueryData(key, value);
				}
			}
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.collections_favorite_update_error(),
			});
		},
		onSuccess: (_res, vars) => {
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
			if (favoritesOnly && !vars.favorited) {
				void queryClient.invalidateQueries({ queryKey: ["circles"] });
				void queryClient.invalidateQueries({ queryKey: ["collectionReleases"] });
			}
		},
	});
}

function TreeResults({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (id: number) => void;
	onDelete: (circle: { id: number; name: string }) => void;
}) {
	const { search, searchType, includeTracks, favoritesOnly, circleId, sort } = Route.useSearch();
	// Default collapsed: plain listings; Default expanded: filtered or searched listings.
	const normalizedSearch = search?.trim() || "";
	const shouldExpandByDefault = Boolean(
		normalizedSearch || includeTracks || favoritesOnly || circleId !== undefined,
	);
	const filterResetKey = JSON.stringify([
		normalizedSearch,
		normalizedSearch ? searchType : "",
		includeTracks,
		favoritesOnly,
		circleId ?? null,
	]);
	const expandable = useExpandableEntries<number>(shouldExpandByDefault, filterResetKey);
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
	const favoriteMutation = useFavoriteCircleMutation(favoritesOnly);

	const circles = data.pages.flatMap((p) => p.circles);

	return (
		<InfiniteResultsSection
			isEmpty={circles.length === 0}
			emptyMessage={m.collections_empty()}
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
						})
					}
					expanded={expandable.isExpanded(circle.id)}
					onToggle={() => expandable.toggle(circle.id)}
					onEdit={() => onEdit(circle.id)}
					onDelete={() => onDelete({ id: circle.id, name: circle.name })}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function GridResults({
	isAdmin,
	showCovers,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	isAdmin: boolean;
	showCovers: boolean;
	onEdit: (id: number) => void;
	onDelete: (circle: { id: number; name: string }) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const currentSearch = Route.useSearch();
	const { search, searchType, includeTracks, favoritesOnly, circleId, sort } = currentSearch;
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		collectionReleasesInfiniteQueryOptions({
			search,
			searchType,
			includeTracks,
			favoritesOnly,
			circleId,
			sort,
		}),
	);
	const favoriteMutation = useFavoriteCircleMutation(favoritesOnly);

	const releases = data.pages.flatMap((p) => p.releases);

	return (
		<InfiniteResultsSection
			isEmpty={releases.length === 0}
			emptyMessage={m.collections_empty()}
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
			listClassName="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2"
		>
			{releases.map((item, index) => (
				<CollectionReleaseGridCard
					key={item.id}
					item={item}
					index={index}
					currentSearch={currentSearch}
					deferred={index >= 9}
					showCovers={showCovers}
					isAdmin={isAdmin}
					onToggleFavorite={() =>
						favoriteMutation.mutate({
							circleId: item.circleId,
							favorited: !item.isFavorited,
						})
					}
					onEdit={() => onEdit(item.circleId)}
					onDelete={() => onDelete({ id: item.circleId, name: item.circleName })}
					onOpenLightbox={onOpenLightbox}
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
	const panelId = useId();
	const hasDetails = releases.length > 0 || infoLinks.length > 0;

	return (
		<ResultListItem deferred={deferred}>
			<div
				className={cn(
					"flex items-start justify-between gap-2",
					hasDetails && expanded && "pb-1",
				)}
			>
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">
						{hasDetails ? (
							<button
								type="button"
								aria-expanded={expanded}
								aria-controls={panelId}
								className="inline-flex min-h-6 cursor-pointer items-center gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
								onClick={onToggle}
							>
								<span>{name}</span>
								<span
									className={cn(
										"iconify size-4 shrink-0 lucide--chevron-right transition-transform",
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
			{hasDetails && (
				<div id={panelId} hidden={!expanded}>
					{releases.length > 0 && (
						<ul className="collection-tree text-xs text-muted-foreground sm:text-sm">
							{releases.map((release) => (
								<ReleaseLine key={release.id} release={release} />
							))}
						</ul>
					)}
					<InfoLinksRow
						links={infoLinks}
						className={releases.length > 0 ? "mt-2" : "border-t-0 pt-0"}
					/>
				</div>
			)}
		</ResultListItem>
	);
}

function CollectionReleaseGridCard({
	item,
	index,
	currentSearch,
	deferred,
	showCovers,
	isAdmin,
	onToggleFavorite,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	item: FetchCollectionReleasesShape["releases"][number];
	index: number;
	currentSearch: ReturnType<typeof Route.useSearch>;
	deferred?: boolean;
	showCovers: boolean;
	isAdmin: boolean;
	onToggleFavorite: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const handleCopyLink = () => void copyToClipboard(item.megaLink, m.common_copied_links());
	const overlayTriggerClass =
		"bg-background/85 backdrop-blur-xs hover:bg-muted dark:bg-background/85 dark:hover:bg-muted";

	const favoriteButton = (overCover: boolean) => (
		<Button
			type="button"
			variant={overCover ? "outline" : "ghost"}
			size="icon-sm"
			aria-pressed={item.isFavorited}
			aria-label={
				item.isFavorited
					? m.collections_favorite_remove_aria({ name: item.circleName })
					: m.collections_favorite_add_aria({ name: item.circleName })
			}
			title={
				item.isFavorited ? m.collections_favorited_title() : m.collections_favorite_title()
			}
			onClick={onToggleFavorite}
			className={cn(
				overCover && overlayTriggerClass,
				item.isFavorited
					? "text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
					: "text-muted-foreground hover:text-foreground",
			)}
		>
			<span className="iconify size-3.5 lucide--star" aria-hidden="true" />
		</Button>
	);

	const cardAction = (overCover: boolean) =>
		isAdmin ? (
			<AdminCardActions
				onCopyLinks={handleCopyLink}
				onEdit={onEdit}
				editLabel={m.common_edit_item({ name: item.circleName })}
				onDelete={onDelete}
				deleteLabel={m.common_delete_item({ name: item.circleName })}
				triggerClassName={overCover ? overlayTriggerClass : undefined}
			/>
		) : (
			<Button
				type="button"
				variant="outline"
				size="icon-sm"
				aria-label={m.common_copy_links()}
				title={m.common_copy_links()}
				className={overCover ? overlayTriggerClass : undefined}
				onClick={handleCopyLink}
			>
				<span className="iconify lucide--copy" aria-hidden="true" />
			</Button>
		);

	return (
		<li
			className={cn(
				"flex flex-col overflow-hidden rounded-md border border-border bg-card",
				deferred && "sharing-grid-item-deferred",
			)}
		>
			<article className="group/card flex h-full flex-col">
				{showCovers && (
					<div className="relative">
						{item.images.length > 0 ? (
							<ReleaseCoverThumbnail
								images={item.images}
								title={item.name}
								index={index}
								variant="card"
								onOpenLightbox={onOpenLightbox}
							/>
						) : (
							<Empty
								aria-hidden="true"
								className="aspect-square w-full shrink-0 gap-0 rounded-none border-b border-border bg-muted/50 p-0 md:p-0"
							>
								<EmptyMedia className="mb-0">
									<span
										className="iconify size-10 text-muted-foreground/50 lucide--disc-3"
										aria-hidden="true"
									/>
								</EmptyMedia>
							</Empty>
						)}
						{item.isFavorited && (
							<div className="absolute top-1.5 left-1.5 z-10">
								{favoriteButton(true)}
							</div>
						)}
						<div className="absolute top-1.5 right-1.5 z-10 flex items-center gap-1 transition-opacity duration-150 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 can-hover:opacity-0 can-hover:group-hover/card:opacity-100">
							{!item.isFavorited && favoriteButton(true)}
							{cardAction(true)}
						</div>
					</div>
				)}

				<div className="flex flex-1 flex-col gap-2 p-2.5">
					<header className="flex flex-col gap-1.5">
						<div className="flex items-start justify-between gap-2">
							<h2 className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-medium">
								<a
									href={item.megaLink}
									target="_blank"
									rel="noopener noreferrer"
									className="hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
								>
									{item.name}
								</a>
							</h2>
							{!showCovers && (
								<div className="flex shrink-0 items-center gap-1">
									{favoriteButton(false)}
									{cardAction(false)}
								</div>
							)}
						</div>

						{item.hasMissing && (
							<div className="flex flex-wrap items-center gap-1">
								<Badge
									variant="outline"
									render={
										<Link to="/missing" search={{ circleId: item.circleId }} />
									}
								>
									{m.nav_missing()}
								</Badge>
							</div>
						)}

						<Link
							to="/"
							search={{ ...currentSearch, circleId: item.circleId }}
							className="truncate text-xs text-muted-foreground hover:text-foreground hover:underline"
						>
							{item.circleName}
						</Link>
					</header>

					{item.tracks && item.tracks.length > 0 && (
						<ul className="max-h-24 space-y-0.5 overflow-y-auto border-t border-border/60 pt-2 text-xs text-muted-foreground">
							{item.tracks.map((track) => (
								<li key={track.id} className="truncate" title={track.name}>
									{track.name}
								</li>
							))}
						</ul>
					)}

					{item.circleInfoLinks.length > 0 && (
						<footer className="mt-auto">
							<InfoLinksRow links={item.circleInfoLinks} />
						</footer>
					)}
				</div>
			</article>
		</li>
	);
}
