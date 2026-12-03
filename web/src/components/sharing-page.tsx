import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, type QueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { LucideCopy } from "lucide-react";
import { type SubmitEvent, Suspense, useRef } from "react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { SearchInput } from "@/components/search-input";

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
import { buildDiscordMessageLink, renderTextWithLinks } from "@/utils/links";

import type { ShareChannel, ShareFormatFilter, ShareSearchType } from "@/types/sharing";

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
				search={search}
				searchType={searchType}
				format={format}
			/>

			<Suspense fallback={<span>Loading...</span>}>
				<SharingResults
					channel={channel}
					search={search}
					searchType={searchType}
					format={format}
				/>
			</Suspense>
		</PageShell>
	);
}

function SharingForm({
	channel,
	search,
	searchType,
	format,
}: {
	channel: ShareChannel;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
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
		<search className="sticky top-18 z-50 bg-background">
			<form
				onSubmit={handleSubmit}
				className="grid h-18 grid-cols-[1fr_8.5rem] items-center gap-x-2 sm:h-10 sm:grid-cols-[7rem_1fr_8.5rem]"
			>
				<FilterSelect<ShareSearchType>
					name="searchType"
					items={SHARE_SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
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
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<ShareFormatFilter>
					name="format"
					items={SHARE_FORMAT_ITEMS}
					value={format}
					ariaLabel="Audio format"
					placeholder="Format"
					triggerClassName="order-2 sm:order-3"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, searchType, value);
					}}
				/>

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function SharingResults({
	channel,
	search,
	searchType,
	format,
}: {
	channel: ShareChannel;
	search?: string;
	searchType: ShareSearchType;
	format: ShareFormatFilter;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		sharingInfiniteQueryOptions({ channel, search, searchType, format }),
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
				<SharedReleaseCard key={item.id} item={item} deferred={index >= 6} />
			))}
		</InfiniteResultsSection>
	);
}

function SharedReleaseCard({
	item,
	deferred,
}: {
	item: FetchSharingShape["releases"][number];
	deferred?: boolean;
}) {
	const posted = formatPostedDate(item.postedAt);

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-1">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<h2 className="font-medium">
						{item.catalog && (
							<span className="text-muted-foreground">[{item.catalog}] </span>
						)}
						{formatDisplayTitle(item)}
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

				<div className="flex shrink-0 items-center gap-1.5">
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
		</ResultListItem>
	);
}
