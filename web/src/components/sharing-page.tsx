import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
	LucideCopy,
	LucideImages,
	LucideLoader2,
	LucidePencil,
	LucidePlus,
	LucideTrash2,
} from "lucide-react";
import { type SubmitEvent, Suspense, useEffect, useRef, useState } from "react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { FilterSelect } from "@/components/filter-select";
import { ImageLightbox } from "@/components/image-lightbox";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { SearchInput } from "@/components/search-input";
import {
	DeleteSharedReleaseDialog,
	SharedReleaseFormDialog,
} from "@/components/sharing/sharing-dialogs";
import { Toggle } from "@/components/toggle";

import { META_KEY_BY_CHANNEL, serverMetaQueryOptions } from "@/queries/meta";
import { type FetchSharingShape, sharingInfiniteQueryOptions } from "@/queries/sharing";

import { copyToClipboard } from "@/utils/clipboard";
import { formatPostedDate } from "@/utils/date";
import {
	getShareChannelHeading,
	getShareChannelTag,
	getShareFormatLabel,
	SHARE_FORMAT_ITEMS,
	SHARE_SEARCH_TYPE_ITEMS,
} from "@/utils/grammar";
import { buildDiscordMessageLink, isDiscordMessageId, renderTextWithLinks } from "@/utils/links";

import type { ShareChannel, ShareFormatFilter, ShareSearchType } from "@/types/sharing";

import { useShowCovers } from "@/hooks/use-show-covers";
import { cn } from "@/utils";

export function loadSharingRoute(
	channel: ShareChannel,
	context: { queryClient: QueryClient },
	deps: {
		search?: string;
		searchType: ShareSearchType;
		format: ShareFormatFilter;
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
			}),
		)
		.catch(noop);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripBracketedToken(text: string, token: string): string {
	const escaped = escapeRegExp(token.trim());
	if (!escaped) return text;
	return text.replace(
		new RegExp(
			`(?:\\[\\s*${escaped}\\s*\\]|\\(\\s*${escaped}\\s*\\)|\\{\\s*${escaped}\\s*\\})`,
			"gi",
		),
		" ",
	);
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
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
};

export function SharingPage({ channel, isAdmin, search, searchType, format }: SharingPageProps) {
	const channelTag = getShareChannelTag(channel);
	const [showCovers, setShowCovers] = useShowCovers();
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<FetchSharingShape["releases"][number] | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<FetchSharingShape["releases"][number] | null>(
		null,
	);

	return (
		<PageShell
			current={channel}
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="rounded bg-accent p-0.5">{channelTag}</code>{" "}
					index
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
				showCovers={showCovers}
				onShowCoversChange={setShowCovers}
				onOpenCreate={() => setCreateOpen(true)}
			/>

			<Suspense fallback={<span>Loading...</span>}>
				<SharingResults
					channel={channel}
					isAdmin={isAdmin}
					search={search}
					searchType={searchType}
					format={format}
					showCovers={showCovers}
					onEdit={(item) => setEditTarget(item)}
					onDelete={(item) => setDeleteTarget(item)}
				/>
			</Suspense>

			{isAdmin && (
				<>
					<SharedReleaseFormDialog
						channel={channel}
						item={editTarget}
						open={createOpen || editTarget !== null}
						onClose={() => {
							setCreateOpen(false);
							setEditTarget(null);
						}}
					/>
					<DeleteSharedReleaseDialog
						channel={channel}
						item={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</>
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
	showCovers,
	onShowCoversChange,
	onOpenCreate,
}: {
	channel: ShareChannel;
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
	onOpenCreate: () => void;
}) {
	const router = useRouter();
	const inputRef = useRef<HTMLInputElement>(null);
	const routePath = `/${channel}` as const;

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to: routePath,
				search: {
					search: searchValue || undefined,
					searchType,
					format,
				},
			}),
		{ wait: 350, key: `HandleSharingSearchChange_${channel}` },
	);

	const handleValueChange = async (
		searchValue: string | undefined,
		currentType: ShareSearchType,
		currentFormat: ShareFormatFilter,
	) => {
		await queueSearchPreload.flush();
		router.navigate({
			to: routePath,
			search: {
				search: searchValue || undefined,
				searchType: currentType,
				format: currentFormat,
				cursor: undefined,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, searchType, format);
	};

	return (
		<search className="sticky top-18 z-50 bg-background pt-1">
			<form
				onSubmit={handleSubmit}
				className={cn(
					"grid items-center gap-1",
					isAdmin
						? "grid-cols-[1fr_1fr_1fr_auto] xs:grid-cols-[1fr_1fr_1fr_auto] md:grid-cols-[7rem_1fr_7rem_8rem_auto]"
						: "grid-cols-[1fr_8.5rem] xs:grid-cols-3 md:grid-cols-[7rem_1fr_7rem_8rem]",
				)}
			>
				<FilterSelect<ShareSearchType>
					name="searchType"
					items={SHARE_SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					triggerClassName="order-1"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, value, format);
					}}
				/>

				<SearchInput
					id={`${channel}-search-input`}
					label={`Search ${getShareChannelHeading(channel)} releases`}
					inputRef={inputRef}
					placeholder={`Search ${getShareChannelTag(channel)}...`}
					defaultValue={search}
					className={cn(
						"order-4 xs:order-last md:order-2 md:col-span-1",
						isAdmin ? "col-span-3 xs:col-span-full" : "col-span-full",
					)}
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<ShareFormatFilter>
					name="format"
					items={SHARE_FORMAT_ITEMS}
					value={format}
					ariaLabel="Audio format"
					placeholder="Format"
					triggerClassName="order-2 md:order-3"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, searchType, value);
					}}
				/>

				<Toggle
					variant="outline"
					title="Show covers"
					pressed={showCovers}
					className="order-3 col-span-2 xs:col-span-1 md:order-4"
					onPressedChange={onShowCoversChange}
				>
					<LucideImages aria-hidden="true" />
					{showCovers ? "Hide covers" : "Show covers"}
				</Toggle>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label={`Add ${getShareChannelHeading(channel)} release`}
						title="Add release"
						className="order-last xs:order-4 md:order-last"
						onClick={onOpenCreate}
					>
						<LucidePlus aria-hidden="true" />
					</Button>
				)}

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function SharingResults({
	channel,
	isAdmin,
	search,
	searchType,
	format,
	showCovers,
	onEdit,
	onDelete,
}: {
	channel: ShareChannel;
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
	showCovers: boolean;
	onEdit: (item: FetchSharingShape["releases"][number]) => void;
	onDelete: (item: FetchSharingShape["releases"][number]) => void;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		sharingInfiniteQueryOptions({ channel, search, searchType, format }),
	);
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);

	const releases = data.pages.flatMap((p) => p.releases);

	return (
		<>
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
						onEdit={() => onEdit(item)}
						onDelete={() => onDelete(item)}
						onOpenLightbox={(images, title) => setLightbox({ title, images, index: 0 })}
					/>
				))}
			</InfiniteResultsSection>

			<ImageLightbox
				open={lightbox !== null}
				title={lightbox?.title ?? ""}
				images={lightbox?.images ?? []}
				index={lightbox?.index ?? 0}
				onIndexChange={(nextIndex) =>
					setLightbox((prev) => (prev ? { ...prev, index: nextIndex } : null))
				}
				onClose={() => setLightbox(null)}
			/>
		</>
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
	onEdit: () => void;
	onDelete: () => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const posted = formatPostedDate(item.postedAt);
	const displayTitle = formatDisplayTitle(item);
	const coverSrc = item.images[0];
	const hasCover = showCovers && Boolean(coverSrc);
	const coverImgRef = useRef<HTMLImageElement>(null);
	const [loadedCoverSrc, setLoadedCoverSrc] = useState<string | null>(null);
	const isCoverLoading = Boolean(hasCover && coverSrc && loadedCoverSrc !== coverSrc);

	useEffect(() => {
		if (
			hasCover &&
			coverSrc &&
			coverImgRef.current?.complete &&
			coverImgRef.current.naturalWidth > 0
		) {
			setLoadedCoverSrc(coverSrc);
		}
	}, [hasCover, coverSrc]);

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

				<div className="flex shrink-0 flex-col-reverse items-end gap-1.5 sm:flex-row sm:items-center">
					{isDiscordMessageId(item.messageId) && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={
								<a
									href={buildDiscordMessageLink(item.channel, item.messageId)}
									target="_blank"
									rel="noopener noreferrer"
								/>
							}
						>
							Discord
						</Button>
					)}
					<div className="flex items-center gap-1">
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() =>
								void copyToClipboard(
									item.downloadLinks.map((l) => l.url).join("\n"),
									"Copied download links to clipboard",
								)
							}
						>
							<LucideCopy className="size-3" />
							Copy Links
						</Button>
						{isAdmin && (
							<>
								<Button
									type="button"
									size="icon-sm"
									variant="outline"
									aria-label={`Edit ${displayTitle}`}
									title="Edit release"
									onClick={onEdit}
								>
									<LucidePencil aria-hidden="true" />
								</Button>
								<Button
									type="button"
									size="icon-sm"
									variant="destructive"
									aria-label={`Delete ${displayTitle}`}
									title="Delete release"
									onClick={onDelete}
								>
									<LucideTrash2 aria-hidden="true" />
								</Button>
							</>
						)}
					</div>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1 pb-2 text-xs text-muted-foreground">
				{posted.label && <time dateTime={posted.iso}>{posted.label}</time>}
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
				{item.downloadLinks.map((link) => (
					<li key={link.url}>
						<Badge
							variant="outline"
							className="text-xs"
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
					{item.infoLinks.map((link) => (
						<a
							key={link.url}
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
						className="relative mx-auto aspect-square w-full max-w-64 shrink-0 cursor-pointer overflow-hidden border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:mx-0 sm:size-24"
					>
						{isCoverLoading && (
							<div
								className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted"
								aria-hidden="true"
							>
								<LucideLoader2 className="size-4 animate-spin text-muted-foreground" />
							</div>
						)}
						<img
							ref={coverImgRef}
							src={coverSrc}
							alt=""
							decoding="async"
							fetchPriority={index === 0 ? "high" : undefined}
							loading={index >= 2 ? "lazy" : undefined}
							onLoad={() => setLoadedCoverSrc(coverSrc ?? null)}
							onError={() => setLoadedCoverSrc(coverSrc ?? null)}
							className={`size-full object-cover transition-opacity duration-150 ${
								isCoverLoading ? "opacity-0" : "opacity-100"
							}`}
						/>
						{item.images.length > 1 && (
							<span className="pointer-events-none absolute right-1 bottom-1 inline-flex items-center gap-0.5 bg-background/85 px-1 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-xs">
								<LucideImages className="size-2.5" aria-hidden="true" />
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
