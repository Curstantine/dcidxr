import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { Empty, EmptyMedia } from "@/components/empty";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import {
	CopyLinksButton,
	formatReleaseDisplayTitle,
	InfoLinksRow,
	ReleaseCardLayout,
	ReleaseCoverThumbnail,
	ReleaseDetailsFooter,
	ReleaseDownloadLinks,
	ReleaseFormatBadge,
} from "@/components/sharing/release-card-parts";
import { SortSelect } from "@/components/sort-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/tooltip";

import { META_KEY_BY_CHANNEL, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";
import { type FetchSharingShape, sharingInfiniteQueryOptions } from "@/queries/sharing";

import { copyToClipboard } from "@/utils/clipboard";
import { formatDateDisplay } from "@/utils/date";
import {
	getShareChannelHeading,
	getShareChannelTag,
	getShareFormatItems,
	getShareLinkStatusItems,
	getShareSearchTypeItems,
} from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type {
	ShareChannel,
	ShareFormatFilter,
	ShareLayout,
	ShareLinkStatusFilter,
	ShareSearchType,
} from "@/types/sharing";
import type { SortOption } from "@/types/sort";

import { useSearchNavigation } from "@/hooks/use-search-navigation";
import { useSharingLayout } from "@/hooks/use-sharing-layout";
import { useShowCovers } from "@/hooks/use-show-covers";

const ImageLightbox = lazy(() =>
	import("@/components/image-lightbox").then((m) => ({
		default: m.ImageLightbox,
	})),
);
const SharedReleaseFormDialog = lazy(() =>
	import("@/components/sharing/sharing-dialogs").then((m) => ({
		default: m.SharedReleaseFormDialog,
	})),
);
const DeleteSharedReleaseDialog = lazy(() =>
	import("@/components/sharing/sharing-dialogs").then((m) => ({
		default: m.DeleteSharedReleaseDialog,
	})),
);
const SubmitReleaseDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.SubmitReleaseDialog,
	})),
);

export function loadSharingRoute(
	channel: ShareChannel,
	context: { queryClient: QueryClient },
	deps: {
		search?: string;
		searchType: ShareSearchType;
		format: ShareFormatFilter;
		linkStatus: ShareLinkStatusFilter;
		releaseId?: number;
		sort?: SortOption;
	},
) {
	context.queryClient.query(serverMetaQueryOptions(META_KEY_BY_CHANNEL[channel])).catch(noop);
	return context.queryClient
		.infiniteQuery(
			sharingInfiniteQueryOptions({
				channel,
				search: deps.search,
				searchType: deps.searchType,
				format: deps.format,
				linkStatus: deps.linkStatus,
				releaseId: deps.releaseId,
				sort: deps.sort,
			}),
		)
		.catch(noop);
}

type SharingPageProps = {
	channel: ShareChannel;
	isAdmin: boolean;
	canAccessCollections: boolean;
	userName: string;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	linkStatus: ShareLinkStatusFilter;
	releaseId?: number;
	sort?: SortOption;
};

export function SharingPage({
	channel,
	isAdmin,
	canAccessCollections,
	userName,
	search,
	searchType,
	format,
	linkStatus,
	releaseId,
	sort,
}: SharingPageProps) {
	const [showCovers] = useShowCovers();
	const [layout, setLayout] = useSharingLayout();
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<FetchSharingShape["releases"][number] | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<FetchSharingShape["releases"][number] | null>(
		null,
	);
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);

	const handleOpenCreate = useCallback(() => setCreateOpen(true), []);
	const handleOpenLightbox = useCallback((images: string[], title: string) => {
		setLightbox({ title, images, index: 0 });
	}, []);

	return (
		<PageShell
			current={channel}
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={getShareChannelHeading(channel)}
			footer={<ServerMetaFooter keys={META_KEY_BY_CHANNEL[channel]} />}
		>
			<TooltipProvider delay={250}>
				<SharingForm
					channel={channel}
					isAdmin={isAdmin}
					search={search}
					searchType={searchType}
					format={format}
					linkStatus={linkStatus}
					releaseId={releaseId}
					sort={sort}
					layout={layout}
					onLayoutChange={setLayout}
					onOpenCreate={handleOpenCreate}
				/>

				<Suspense fallback={<ResultsFallback />}>
					<SharingResults
						channel={channel}
						isAdmin={isAdmin}
						search={search}
						searchType={searchType}
						format={format}
						linkStatus={linkStatus}
						releaseId={releaseId}
						sort={sort}
						layout={layout}
						showCovers={showCovers}
						onEdit={setEditTarget}
						onDelete={setDeleteTarget}
						onOpenLightbox={handleOpenLightbox}
					/>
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

			{isAdmin && (createOpen || editTarget !== null) && (
				<Suspense fallback={null}>
					<SharedReleaseFormDialog
						channel={channel}
						item={editTarget}
						open
						onClose={() => {
							setCreateOpen(false);
							setEditTarget(null);
						}}
					/>
				</Suspense>
			)}

			{!isAdmin && createOpen && (
				<Suspense fallback={null}>
					<SubmitReleaseDialog
						open
						initialChannel={channel}
						userName={userName}
						onClose={() => setCreateOpen(false)}
					/>
				</Suspense>
			)}

			{isAdmin && deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteSharedReleaseDialog
						channel={channel}
						item={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function SharingLayoutToggle({
	value,
	onValueChange,
}: {
	value: ShareLayout;
	onValueChange: (next: ShareLayout) => void;
}) {
	const options: readonly { value: ShareLayout; label: string; icon: string }[] = [
		{ value: "list", label: m.sharing_layout_list(), icon: "lucide--list" },
		{ value: "grid", label: m.sharing_layout_grid(), icon: "lucide--layout-grid" },
	];

	return (
		<ToggleGroup<ShareLayout>
			variant="outline"
			value={[value]}
			aria-label={m.sharing_layout_aria()}
			className="shrink-0"
			onValueChange={(nextValues) => {
				const next = nextValues[0];
				if (next === "list" || next === "grid") {
					onValueChange(next);
				}
			}}
		>
			{options.map((opt) => (
				<Tooltip key={opt.value}>
					<TooltipTrigger
						render={
							<ToggleGroupItem
								value={opt.value}
								aria-label={opt.label}
								title={opt.label}
							/>
						}
					>
						<span className={cn("iconify size-3.5", opt.icon)} aria-hidden="true" />
					</TooltipTrigger>
					<TooltipContent>{opt.label}</TooltipContent>
				</Tooltip>
			))}
		</ToggleGroup>
	);
}

function SharingForm({
	channel,
	isAdmin,
	search,
	searchType,
	format,
	linkStatus,
	releaseId,
	sort,
	layout,
	onLayoutChange,
	onOpenCreate,
}: {
	channel: ShareChannel;
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	linkStatus: ShareLinkStatusFilter;
	releaseId?: number;
	sort?: SortOption;
	layout: ShareLayout;
	onLayoutChange: (next: ShareLayout) => void;
	onOpenCreate: () => void;
}) {
	const routePath = `/${channel}` as const;
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: routePath,
		debouncerKey: `HandleSharingSearchChange_${channel}`,
		currentSearch: { search, searchType, format, linkStatus, releaseId, sort },
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"grid items-center gap-1",
					"grid-cols-2 sm:grid-cols-4 lg:grid-cols-[6.5rem_1fr_6.5rem_7rem_9rem_auto]",
				)}
			>
				<FilterSelect<ShareSearchType>
					name="searchType"
					items={getShareSearchTypeItems()}
					value={searchType}
					ariaLabel={m.common_search_type()}
					placeholder={m.common_query()}
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<div className="order-998 col-span-full flex items-center gap-1 lg:contents">
					<SearchInput
						id={`${channel}-search-input`}
						label={m.sharing_search_label({ channel: getShareChannelHeading(channel) })}
						inputRef={inputRef}
						placeholder={m.sharing_search_placeholder({
							channel: getShareChannelTag(channel),
						})}
						defaultValue={search}
						className="flex-1 lg:order-[unset]"
						onChange={(value) => queueSearchPreload.maybeExecute(value)}
					/>

					<div className="flex shrink-0 items-center gap-1 lg:order-last">
						<SharingLayoutToggle value={layout} onValueChange={onLayoutChange} />

						<Button
							type="button"
							size="icon"
							aria-label={
								isAdmin
									? m.sharing_add_release_aria({
											channel: getShareChannelHeading(channel),
										})
									: m.sharing_submit_release_aria({
											channel: getShareChannelTag(channel),
										})
							}
							title={
								isAdmin ? m.sharing_add_release() : m.sharing_submit_for_approval()
							}
							className="shrink-0"
							onClick={onOpenCreate}
						>
							<span className="iconify lucide--plus" aria-hidden="true" />
						</Button>
					</div>
				</div>

				<FilterSelect<ShareFormatFilter>
					name="format"
					items={getShareFormatItems()}
					value={format}
					ariaLabel={m.sharing_audio_format_aria()}
					placeholder={m.common_format()}
					onValueChange={(value) => navigateWithSearch({ format: value })}
				/>

				<FilterSelect<ShareLinkStatusFilter>
					name="linkStatus"
					items={getShareLinkStatusItems()}
					value={linkStatus}
					ariaLabel={m.sharing_link_status_aria()}
					placeholder={m.common_links()}
					onValueChange={(value) => navigateWithSearch({ linkStatus: value })}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={hasSearch}
					onValueChange={(value) => navigateWithSearch({ sort: value })}
				/>
			</SearchBar>

			{releaseId !== undefined && (
				<ActiveFilterBanner
					message={m.sharing_showing_linked_release()}
					clearTo={routePath}
					clearSearch={{
						search,
						searchType,
						format,
						linkStatus,
						releaseId: undefined,
						sort,
					}}
					clearLabel={m.common_show_all()}
				/>
			)}
		</>
	);
}

function SharingResults({
	channel,
	isAdmin,
	search,
	searchType,
	format,
	linkStatus,
	releaseId,
	sort,
	layout,
	showCovers,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	channel: ShareChannel;
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	linkStatus: ShareLinkStatusFilter;
	releaseId?: number;
	sort?: SortOption;
	layout: ShareLayout;
	showCovers: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		sharingInfiniteQueryOptions({
			channel,
			search,
			searchType,
			format,
			linkStatus,
			releaseId,
			sort,
		}),
	);

	const releases = data.pages.flatMap((p) => p.releases);
	const isGrid = layout === "grid";

	return (
		<InfiniteResultsSection
			isEmpty={releases.length === 0}
			emptyMessage={m.sharing_empty()}
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
			listClassName={
				isGrid
					? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2"
					: undefined
			}
		>
			{releases.map((item, index) =>
				isGrid ? (
					<SharedReleaseGridCard
						key={item.id}
						item={item}
						index={index}
						deferred={index >= 9}
						showCovers={showCovers}
						isAdmin={isAdmin}
						onEdit={onEdit}
						onDelete={onDelete}
						onOpenLightbox={onOpenLightbox}
					/>
				) : (
					<SharedReleaseCard
						key={item.id}
						item={item}
						index={index}
						deferred={index >= 6}
						showCovers={showCovers}
						isAdmin={isAdmin}
						onEdit={onEdit}
						onDelete={onDelete}
						onOpenLightbox={onOpenLightbox}
					/>
				),
			)}
		</InfiniteResultsSection>
	);
}

function SharedReleaseCard({
	item,
	index,
	deferred,
	showCovers,
	isAdmin,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	item: FetchSharingShape["releases"][number];
	index: number;
	deferred?: boolean;
	showCovers: boolean;
	isAdmin: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const created = formatDateDisplay(item.createdAt);
	const displayTitle = formatReleaseDisplayTitle(item);
	const liveUrls = item.downloadLinks.filter((l) => l.status !== "dead").map((l) => l.url);
	const copyUrls = liveUrls.length > 0 ? liveUrls : item.downloadLinks.map((l) => l.url);

	const cardContent = (
		<>
			<div className="flex items-start justify-between gap-2 pb-1">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<h2 className="font-medium">
						{item.catalog && (
							<span className="text-muted-foreground">[{item.catalog}] </span>
						)}
						{displayTitle}
					</h2>
					{item.event && (
						<Badge variant="outline" className="cursor-default">
							{item.event}
						</Badge>
					)}
					<ReleaseFormatBadge format={item.format} formatKind={item.formatKind} />
					{item.linkStatus === "dead" && (
						<Badge variant="destructive" className="cursor-default">
							{m.sharing_dead_links()}
						</Badge>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{isAdmin ? (
						<AdminCardActions
							onCopyLinks={() =>
								void copyToClipboard(copyUrls.join("\n"), m.common_copied_links())
							}
							onEdit={() => onEdit(item)}
							editLabel={m.common_edit_item({ name: displayTitle })}
							onDelete={() => onDelete(item)}
							deleteLabel={m.common_delete_item({ name: displayTitle })}
						/>
					) : (
						<CopyLinksButton urls={copyUrls} />
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1 pb-2 text-xs text-muted-foreground">
				{created.label && <time dateTime={created.iso}>{created.label}</time>}
				{item.authorName && (
					<>
						<span>•</span>
						<span>{m.common_by_author({ name: item.authorName })}</span>
					</>
				)}
				{item.genre && (
					<>
						<span>•</span>
						<span>{m.common_genre_value({ genre: item.genre })}</span>
					</>
				)}
			</div>

			<ReleaseDownloadLinks links={item.downloadLinks} />

			<ReleaseDetailsFooter notes={item.notes} infoLinks={item.infoLinks} />
		</>
	);

	return (
		<ReleaseCardLayout
			images={item.images}
			title={displayTitle}
			index={index}
			deferred={deferred}
			showCovers={showCovers}
			onOpenLightbox={onOpenLightbox}
		>
			{cardContent}
		</ReleaseCardLayout>
	);
}

function SharedReleaseGridCard({
	item,
	index,
	deferred,
	showCovers,
	isAdmin,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	item: FetchSharingShape["releases"][number];
	index: number;
	deferred?: boolean;
	showCovers: boolean;
	isAdmin: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const created = formatDateDisplay(item.createdAt);
	const displayTitle = formatReleaseDisplayTitle(item);
	const liveUrls = item.downloadLinks.filter((l) => l.status !== "dead").map((l) => l.url);
	const copyUrls = liveUrls.length > 0 ? liveUrls : item.downloadLinks.map((l) => l.url);
	const handleCopyLinks = () =>
		void copyToClipboard(copyUrls.join("\n"), m.common_copied_links());
	const overlayTriggerClass =
		"bg-background/85 backdrop-blur-xs hover:bg-muted dark:bg-background/85 dark:hover:bg-muted";

	const cardAction = (overCover: boolean) =>
		isAdmin ? (
			<AdminCardActions
				onCopyLinks={handleCopyLinks}
				onEdit={() => onEdit(item)}
				editLabel={m.common_edit_item({ name: displayTitle })}
				onDelete={() => onDelete(item)}
				deleteLabel={m.common_delete_item({ name: displayTitle })}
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
				onClick={handleCopyLinks}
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
								title={displayTitle}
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
						<div className="absolute top-1.5 right-1.5 z-10 transition-opacity duration-150 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 can-hover:opacity-0 can-hover:group-hover/card:opacity-100">
							{cardAction(true)}
						</div>
					</div>
				)}

				<div className="flex flex-1 flex-col gap-2 p-2.5">
					<header className="flex flex-col gap-1.5">
						<div className="flex items-start justify-between gap-2">
							<h2 className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-medium">
								{item.catalog && (
									<span className="text-muted-foreground">[{item.catalog}] </span>
								)}
								{displayTitle}
							</h2>
							{!showCovers && <div className="shrink-0">{cardAction(false)}</div>}
						</div>

						{(item.event ||
							item.format ||
							item.formatKind !== "other" ||
							item.linkStatus === "dead") && (
							<div className="flex flex-wrap items-center gap-1">
								{item.event && (
									<Badge variant="outline" className="cursor-default">
										{item.event}
									</Badge>
								)}
								<ReleaseFormatBadge
									format={item.format}
									formatKind={item.formatKind}
								/>
								{item.linkStatus === "dead" && (
									<Badge variant="destructive" className="cursor-default">
										{m.sharing_dead_links()}
									</Badge>
								)}
							</div>
						)}

						{item.genre && (
							<p className="truncate text-xs text-muted-foreground">
								{m.common_genre_value({ genre: item.genre })}
							</p>
						)}
					</header>

					<ReleaseDownloadLinks links={item.downloadLinks} className="mb-0" />

					{item.notes && (
						<div className="border-t border-border/60 pt-2">
							<p className="line-clamp-2 text-xs whitespace-pre-line text-muted-foreground">
								{renderTextWithLinks(item.notes)}
							</p>
						</div>
					)}

					<InfoLinksRow links={item.infoLinks} />

					<footer className="mt-auto flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-t border-border/60 pt-2 text-xs text-muted-foreground">
						{created.label && (
							<time dateTime={created.iso} className="shrink-0">
								{created.label}
							</time>
						)}
						{item.authorName && (
							<>
								{created.label && <span aria-hidden="true">•</span>}
								<span className="truncate">
									{m.common_by_author({ name: item.authorName })}
								</span>
							</>
						)}
					</footer>
				</div>
			</article>
		</li>
	);
}
