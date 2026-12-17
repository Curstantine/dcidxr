import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import {
	CopyLinksButton,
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
	getShareFormatLabel,
	SHARE_FORMAT_ITEMS,
	SHARE_LINK_STATUS_ITEMS,
	SHARE_SEARCH_TYPE_ITEMS,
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
				sort: deps.sort,
			}),
		)
		.catch(noop);
}

function stripBracketedToken(text: string, token: string): string {
	const needle = token.trim().toLowerCase();
	if (!needle) return text;

	const lower = text.toLowerCase();
	let out = "";
	let cursor = 0;

	while (cursor < text.length) {
		const ch = text[cursor];
		const closeCh = ch === "[" ? "]" : ch === "(" ? ")" : ch === "{" ? "}" : null;
		if (closeCh) {
			const end = text.indexOf(closeCh, cursor + 1);
			if (end !== -1 && lower.slice(cursor + 1, end).trim() === needle) {
				out += " ";
				cursor = end + 1;
				continue;
			}
		}
		out += ch;
		cursor += 1;
	}

	return out;
}

function normalizeForTitleMatch(text: string): string {
	return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

function isAsciiWordChar(ch: string | undefined): boolean {
	return Boolean(ch && ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")));
}

function containsArtistName(haystack: string, artist: string): boolean {
	const normalizedArtist = normalizeForTitleMatch(artist);
	if (!normalizedArtist) return true;

	const normalizedHaystack = normalizeForTitleMatch(haystack);
	const checkStart = isAsciiWordChar(normalizedArtist[0]);
	const checkEnd = isAsciiWordChar(normalizedArtist[normalizedArtist.length - 1]);

	let idx = normalizedHaystack.indexOf(normalizedArtist);
	while (idx !== -1) {
		const startOk = !checkStart || idx === 0 || !isAsciiWordChar(normalizedHaystack[idx - 1]);
		const endIdx = idx + normalizedArtist.length;
		const endOk =
			!checkEnd ||
			endIdx === normalizedHaystack.length ||
			!isAsciiWordChar(normalizedHaystack[endIdx]);
		if (startOk && endOk) {
			return true;
		}
		idx = normalizedHaystack.indexOf(normalizedArtist, idx + 1);
	}

	return false;
}

function formatDisplayTitle(item: FetchSharingShape["releases"][number]): string {
	let result = item.title;

	if (item.event) {
		result = stripBracketedToken(result, item.event);
	}
	if (item.catalog) {
		result = stripBracketedToken(result, item.catalog);
	}
	if (item.format) {
		result = stripBracketedToken(result, item.format);
	}
	if (item.formatKind !== "other") {
		const kindLabel = getShareFormatLabel(item.formatKind);
		if (kindLabel) {
			result = stripBracketedToken(result, kindLabel);
		}
	}

	const cleaned = result.replace(/\s+/g, " ").trim();
	const baseTitle = cleaned || item.title.trim() || item.title;
	const artist = item.artist?.trim();

	if (
		artist &&
		!containsArtistName(baseTitle, artist) &&
		!containsArtistName(item.title, artist)
	) {
		return `${artist} - ${baseTitle}`;
	}

	return baseTitle;
}

type SharingPageProps = {
	channel: ShareChannel;
	isAdmin: boolean;
	userName: string;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	linkStatus: ShareLinkStatusFilter;
	sort?: SortOption;
};

export function SharingPage({
	channel,
	isAdmin,
	userName,
	search,
	searchType,
	format,
	linkStatus,
	sort,
}: SharingPageProps) {
	const channelTag = getShareChannelTag(channel);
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
			title={
				<>
					Doujin Cafe - <code className="bg-accent p-0.5">{channelTag}</code> index
				</>
			}
			footer={<ServerMetaFooter keys={META_KEY_BY_CHANNEL[channel]} />}
		>
			<SharingForm
				channel={channel}
				isAdmin={isAdmin}
				search={search}
				searchType={searchType}
				format={format}
				linkStatus={linkStatus}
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
	sort?: SortOption;
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
	onOpenCreate: () => void;
}) {
	const routePath = `/${channel}` as const;
	const isFts = searchType === "all" && Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, isFts);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: routePath,
		debouncerKey: `HandleSharingSearchChange_${channel}`,
		currentSearch: { search, searchType, format, linkStatus, sort },
	});

	return (
		<SearchBar
			onSubmit={handleSubmit}
			className={cn(
				"grid items-center gap-1",
				"grid-cols-[7rem_1fr_1fr_auto] sm:grid-cols-[repeat(5,1fr)_auto] lg:grid-cols-[6.5rem_1fr_6.5rem_7rem_9rem_auto_auto]",
			)}
		>
			<FilterSelect<ShareSearchType>
				name="searchType"
				items={SHARE_SEARCH_TYPE_ITEMS}
				value={searchType}
				ariaLabel="Search type"
				placeholder="Query"
				onValueChange={(value) => navigateWithSearch({ searchType: value })}
			/>

			<SearchInput
				id={`${channel}-search-input`}
				label={`Search ${getShareChannelHeading(channel)} releases`}
				inputRef={inputRef}
				placeholder={`Search ${getShareChannelTag(channel)}...`}
				defaultValue={search}
				// className="col-span-2 sm:col-span-4 lg:col-span-1"
				className="order-998 col-span-3 sm:col-span-5 lg:order-[unset] lg:col-span-1"
				onChange={(value) => queueSearchPreload.maybeExecute(value)}
			/>

			<FilterSelect<ShareFormatFilter>
				name="format"
				items={SHARE_FORMAT_ITEMS}
				value={format}
				ariaLabel="Audio format"
				placeholder="Format"
				onValueChange={(value) => navigateWithSearch({ format: value })}
			/>

			<FilterSelect<ShareLinkStatusFilter>
				name="linkStatus"
				items={SHARE_LINK_STATUS_ITEMS}
				value={linkStatus}
				ariaLabel="Link status"
				placeholder="Links"
				triggerClassName="col-span-2 sm:col-span-1"
				onValueChange={(value) => navigateWithSearch({ linkStatus: value })}
			/>

			<SortSelect
				value={effectiveSort}
				showRelevance={isFts}
				triggerClassName="col-span-2 sm:col-span-1"
				onValueChange={(value) => navigateWithSearch({ sort: value })}
			/>

			<Toggle
				variant="outline"
				title="Show covers"
				pressed={showCovers}
				className="col-span-2 lg:col-span-1"
				onPressedChange={onShowCoversChange}
			>
				<span className="iconify lucide--images" aria-hidden="true" />
				Show covers
			</Toggle>

			<Button
				type="button"
				size="icon"
				aria-label={
					isAdmin
						? `Add ${getShareChannelHeading(channel)} release`
						: `Submit release to ${getShareChannelTag(channel)}`
				}
				title={isAdmin ? "Add release" : "Submit release for approval"}
				className="order-last"
				onClick={onOpenCreate}
			>
				<span className="iconify lucide--plus" aria-hidden="true" />
			</Button>
		</SearchBar>
	);
}

function SharingResults({
	channel,
	isAdmin,
	search,
	searchType,
	format,
	linkStatus,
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
	sort?: SortOption;
	showCovers: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		sharingInfiniteQueryOptions({ channel, search, searchType, format, linkStatus, sort }),
	);

	const releases = data.pages.flatMap((p) => p.releases);

	return (
		<TooltipProvider delay={250}>
			<InfiniteResultsSection
				isEmpty={releases.length === 0}
				emptyMessage="No releases found"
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
	const displayTitle = formatDisplayTitle(item);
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
							Dead links
						</Badge>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					<CopyLinksButton urls={copyUrls} />
					{isAdmin && (
						<AdminCardActions
							onEdit={() => onEdit(item)}
							editLabel={`Edit ${displayTitle}`}
							onDelete={() => onDelete(item)}
							deleteLabel={`Delete ${displayTitle}`}
						/>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1 pb-2 text-xs text-muted-foreground">
				{created.label && <time dateTime={created.iso}>{created.label}</time>}
				{item.authorName && (
					<>
						<span>•</span>
						<span>by {item.authorName}</span>
					</>
				)}
				{item.genre && (
					<>
						<span>•</span>
						<span>Genre: {item.genre}</span>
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
