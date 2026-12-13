import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useState } from "react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { SortSelect } from "@/components/sort-select";
import { Toggle } from "@/components/toggle";

import { META_KEY_BY_CHANNEL, serverMetaQueryOptions } from "@/queries/meta";
import { resolveEffectiveSort } from "@/queries/search-helpers";
import { type FetchSharingShape, sharingInfiniteQueryOptions } from "@/queries/sharing";

import { copyToClipboard } from "@/utils/clipboard";
import { formatDateDisplay } from "@/utils/date";
import {
	getShareChannelHeading,
	getShareChannelTag,
	getShareFormatLabel,
	SHARE_FORMAT_ITEMS,
	SHARE_SEARCH_TYPE_ITEMS,
} from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type { ShareChannel, ShareFormatFilter, ShareSearchType } from "@/types/sharing";
import type { SortOption } from "@/types/sort";

import { useCachedImageLoad } from "@/hooks/use-cached-image";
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
	return cleaned || item.title;
}

type SharingPageProps = {
	channel: ShareChannel;
	isAdmin: boolean;
	userName: string;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	sort?: SortOption;
};

export function SharingPage({
	channel,
	isAdmin,
	userName,
	search,
	searchType,
	format,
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
				sort={sort}
				showCovers={showCovers}
				onShowCoversChange={setShowCovers}
				onOpenCreate={handleOpenCreate}
			/>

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
				<SharingResults
					channel={channel}
					isAdmin={isAdmin}
					search={search}
					searchType={searchType}
					format={format}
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
		buildPreloadSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			format,
			sort,
		}),
		buildNavigateSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			format,
			sort,
		}),
	});

	return (
		<SearchBar
			onSubmit={handleSubmit}
			className="grid-cols-[7rem_1fr_auto] items-center gap-1 sm:grid-cols-[7rem_1fr_auto_auto] md:grid-cols-[7rem_1fr_7rem_9.5rem_auto_auto]"
		>
			<FilterSelect<ShareSearchType>
				name="searchType"
				items={SHARE_SEARCH_TYPE_ITEMS}
				value={searchType}
				ariaLabel="Search type"
				placeholder="Query"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType: value,
						format,
						sort,
					});
				}}
			/>

			<SearchInput
				id={`${channel}-search-input`}
				label={`Search ${getShareChannelHeading(channel)} releases`}
				inputRef={inputRef}
				placeholder={`Search ${getShareChannelTag(channel)}...`}
				defaultValue={search}
				className="col-span-2 sm:col-span-3 md:col-span-1"
				onChange={(value) => queueSearchPreload.maybeExecute(value)}
			/>

			<FilterSelect<ShareFormatFilter>
				name="format"
				items={SHARE_FORMAT_ITEMS}
				value={format}
				ariaLabel="Audio format"
				placeholder="Format"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType,
						format: value,
						sort,
					});
				}}
			/>

			<SortSelect
				value={effectiveSort}
				showRelevance={isFts}
				triggerClassName="col-span-2 sm:col-span-1"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						searchType,
						format,
						sort: value,
					});
				}}
			/>

			<Toggle
				variant="outline"
				title="Show covers"
				pressed={showCovers}
				className="col-span-2 sm:col-span-1"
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
	sort?: SortOption;
	showCovers: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		sharingInfiniteQueryOptions({ channel, search, searchType, format, sort }),
	);

	const releases = data.pages.flatMap((p) => p.releases);

	return (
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
	const coverSrc = item.images[0];
	const hasCover = showCovers && Boolean(coverSrc);
	const { imgRef, isLoaded, handleLoadOrError } = useCachedImageLoad(hasCover ? coverSrc : null);
	const isCoverLoading = Boolean(hasCover && coverSrc && !isLoaded);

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
					{item.format && (
						<Badge
							variant={item.formatKind === "lossless" ? "secondary" : "outline"}
							className="cursor-default"
						>
							{item.format}
						</Badge>
					)}
					{!item.format && item.formatKind !== "other" && (
						<Badge
							variant={item.formatKind === "lossless" ? "secondary" : "outline"}
							className="cursor-default"
						>
							{getShareFormatLabel(item.formatKind)}
						</Badge>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="w-7 px-0 sm:w-auto sm:px-2.5"
						onClick={() =>
							void copyToClipboard(
								item.downloadLinks.map((l) => l.url).join("\n"),
								"Copied download links to clipboard",
							)
						}
					>
						<span className="iconify size-3 lucide--copy" aria-hidden="true" />
						<span className="sr-only sm:not-sr-only">Copy Links</span>
					</Button>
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

			<ul className="mb-3 flex flex-wrap items-center gap-1.5">
				{item.downloadLinks.map((link, idx) => (
					<li key={`${link.url}-${idx}`}>
						<Badge
							variant="outline"
							render={<a href={link.url} target="_blank" rel="noopener noreferrer" />}
						>
							<DownloadHostIcon host={link.host} />
							{link.label ?? link.host}
						</Badge>
					</li>
				))}
			</ul>

			{item.notes && (
				<p className="border-t border-border/60 py-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}

			{item.infoLinks.length > 0 && (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
					{item.infoLinks.map((link, idx) => (
						<a
							key={`${link.url}-${idx}`}
							href={link.url}
							target="_blank"
							rel="noopener noreferrer"
							className="underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground"
						>
							{link.label}
						</a>
					))}
				</div>
			)}
		</>
	);

	return (
		<ResultListItem deferred={deferred}>
			{hasCover ? (
				<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
					<button
						type="button"
						onClick={() => onOpenLightbox(item.images, displayTitle)}
						aria-label={`View ${item.images.length} cover image${item.images.length === 1 ? "" : "s"} for ${displayTitle}`}
						className="relative mx-auto aspect-square w-full max-w-64 shrink-0 cursor-pointer overflow-hidden border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:mx-0 sm:size-32"
					>
						{isCoverLoading && (
							<div
								className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted"
								aria-hidden="true"
							>
								<span
									className="iconify size-4 animate-spin text-muted-foreground lucide--loader-2"
									aria-hidden="true"
								/>
							</div>
						)}
						<img
							ref={imgRef}
							src={coverSrc}
							alt=""
							width={128}
							height={128}
							decoding="async"
							fetchPriority={index === 0 ? "high" : undefined}
							loading={index >= 2 ? "lazy" : undefined}
							onLoad={handleLoadOrError}
							onError={handleLoadOrError}
							className={`size-full object-cover transition-opacity duration-150 ${
								isCoverLoading ? "opacity-0" : "opacity-100"
							}`}
						/>
						{item.images.length > 1 && (
							<span className="pointer-events-none absolute right-1 bottom-1 inline-flex items-center gap-0.5 bg-background/85 px-1 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-xs">
								<span
									className="iconify size-2.5 lucide--images"
									aria-hidden="true"
								/>
								{item.images.length}
							</span>
						)}
					</button>
					<div className="min-w-0 flex-1">{cardContent}</div>
				</div>
			) : (
				cardContent
			)}
		</ResultListItem>
	);
}
