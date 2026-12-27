import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import {
	CopyLinksButton,
	formatReleaseDisplayTitle,
	InfoLinksRow,
	ReleaseCoverThumbnail,
	ReleaseDownloadLinks,
	ReleaseFormatBadge,
} from "@/components/sharing/release-card-parts";
import { SortSelect } from "@/components/sort-select";
import { Toggle } from "@/components/toggle";
import { TooltipProvider } from "@/components/tooltip";

import { META_KEY_BY_CHANNEL, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";
import { type FetchSharingShape, sharingInfiniteQueryOptions } from "@/queries/sharing";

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
	ShareLinkStatusFilter,
	ShareSearchType,
} from "@/types/sharing";
import type { SortOption } from "@/types/sort";

import { useSearchNavigation } from "@/hooks/use-search-navigation";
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
	const [showCovers, setShowCovers] = useShowCovers();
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
			<SharingForm
				channel={channel}
				isAdmin={isAdmin}
				search={search}
				searchType={searchType}
				format={format}
				linkStatus={linkStatus}
				releaseId={releaseId}
				sort={sort}
				showCovers={showCovers}
				onShowCoversChange={setShowCovers}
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
					showCovers={showCovers}
					onEdit={setEditTarget}
					onDelete={setDeleteTarget}
					onOpenLightbox={handleOpenLightbox}
				/>
			</Suspense>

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

function SharingForm({
	channel,
	isAdmin,
	search,
	searchType,
	format,
	linkStatus,
	releaseId,
	sort,
	showCovers,
	onShowCoversChange,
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
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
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
					"grid-cols-[7rem_1fr_1fr_auto] sm:grid-cols-[repeat(5,1fr)_auto] lg:grid-cols-[6.5rem_1fr_6.5rem_7rem_9rem_auto_auto]",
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

				<SearchInput
					id={`${channel}-search-input`}
					label={m.sharing_search_label({ channel: getShareChannelHeading(channel) })}
					inputRef={inputRef}
					placeholder={m.sharing_search_placeholder({
						channel: getShareChannelTag(channel),
					})}
					defaultValue={search}
					// className="col-span-2 sm:col-span-4 lg:col-span-1"
					className="order-998 col-span-3 sm:col-span-5 lg:order-[unset] lg:col-span-1"
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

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
					triggerClassName="col-span-2 sm:col-span-1"
					onValueChange={(value) => navigateWithSearch({ linkStatus: value })}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={hasSearch}
					triggerClassName="col-span-2 sm:col-span-1"
					onValueChange={(value) => navigateWithSearch({ sort: value })}
				/>

				<Toggle
					variant="outline"
					title={m.common_show_covers()}
					pressed={showCovers}
					className="col-span-2 lg:col-span-1"
					onPressedChange={onShowCoversChange}
				>
					<span className="iconify lucide--images" aria-hidden="true" />
					{m.common_show_covers()}
				</Toggle>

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
					title={isAdmin ? m.sharing_add_release() : m.sharing_submit_for_approval()}
					className="order-last"
					onClick={onOpenCreate}
				>
					<span className="iconify lucide--plus" aria-hidden="true" />
				</Button>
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

	return (
		<TooltipProvider delay={250}>
			<InfiniteResultsSection
				isEmpty={releases.length === 0}
				emptyMessage={m.sharing_empty()}
				hasNextPage={hasNextPage}
				isFetchingNextPage={isFetchingNextPage}
				onFetchNextPage={() => fetchNextPage()}
			>
				{releases.map((item, index) => (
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
				))}
			</InfiniteResultsSection>
		</TooltipProvider>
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
	const hasCover = showCovers && item.images.length > 0;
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
					<CopyLinksButton urls={copyUrls} />
					{isAdmin && (
						<AdminCardActions
							onEdit={() => onEdit(item)}
							editLabel={m.common_edit_item({ name: displayTitle })}
							onDelete={() => onDelete(item)}
							deleteLabel={m.common_delete_item({ name: displayTitle })}
						/>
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

			{item.notes && (
				<p className="border-t border-border/60 py-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}

			<InfoLinksRow links={item.infoLinks} />
		</>
	);

	return (
		<ResultListItem deferred={deferred}>
			{hasCover ? (
				<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
					<ReleaseCoverThumbnail
						images={item.images}
						title={displayTitle}
						index={index}
						size="md"
						onOpenLightbox={onOpenLightbox}
					/>
					<div className="min-w-0 flex-1">{cardContent}</div>
				</div>
			) : (
				cardContent
			)}
		</ResultListItem>
	);
}
