import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { LucideCopy, LucideGitBranch, LucideSearch } from "lucide-react";
import { type ChangeEvent, type SubmitEvent, Suspense, useEffect, useRef } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/input-group";
import { Kbd } from "@/components/kbd";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { SiteNav } from "@/components/site-nav";

import { type ChannelMetaKey, channelMetaQueryOptions } from "@/queries/meta";
import { type FetchSharingShape, sharingInfiniteQueryOptions } from "@/queries/sharing";

import {
	getServerMetaLabel,
	getShareChannelHeading,
	getShareChannelTag,
	getShareFormatLabel,
	SHARE_FORMAT_ITEMS,
	SHARE_SEARCH_TYPE_ITEMS,
} from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type { ShareChannel, ShareFormatFilter, ShareSearchType } from "@/types/sharing";

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

function formatPostedDate(value: Date | string): { iso: string; label: string } {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		return { iso: "", label: "" };
	}
	return {
		iso: date.toISOString(),
		label: DATE_FORMATTER.format(date),
	};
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

const META_KEY_BY_CHANNEL: Record<ShareChannel, ChannelMetaKey> = {
	misc: "last_misc_indexed",
	ost: "last_ost_indexed",
	upload: "last_upload_indexed",
};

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
		<main className="mx-auto max-w-4xl px-2">
			<a
				href="#results"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring"
			>
				Skip to results
			</a>
			<SiteNav
				current={channel}
				isAdmin={isAdmin}
				title={
					<>
						Doujin Cafe - <code className="rounded bg-accent p-0.5">{channelTag}</code>{" "}
						index
					</>
				}
			/>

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

			<footer className="mt-8 flex justify-end border-t border-border py-4 text-sm">
				<SharingFooterInfo channel={channel} />

				<div className="flex-1" />
				<a
					href={import.meta.env.VITE_SOURCE_URL}
					target="_blank"
					rel="noopener noreferrer"
					aria-label="Source"
				>
					<LucideGitBranch className="size-4" />
				</a>
			</footer>
		</main>
	);
}

function SharingFooterInfo({ channel }: { channel: ShareChannel }) {
	const { data } = useSuspenseQuery(channelMetaQueryOptions(META_KEY_BY_CHANNEL[channel]));

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">Metadata</h2>
			{data.map(({ key, value }) => (
				<span key={key} className="text-xs text-muted-foreground">
					{getServerMetaLabel(key)}: {value}
				</span>
			))}
		</section>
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

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.key === "k" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				inputRef.current?.focus();
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, []);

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
				<Select<ShareSearchType>
					name="searchType"
					items={SHARE_SEARCH_TYPE_ITEMS}
					value={searchType}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, value, format);
					}}
				>
					<SelectTrigger className="w-full" aria-label="Search type">
						<SelectValue placeholder="Query" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{SHARE_SEARCH_TYPE_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

				<label htmlFor={`${channel}-search-input`} className="sr-only">
					Search {getShareChannelHeading(channel)} releases
				</label>
				<InputGroup className="order-3 col-span-full sm:order-2 sm:col-span-1">
					<InputGroupInput
						id={`${channel}-search-input`}
						ref={inputRef}
						type="search"
						name="search"
						placeholder={`Search ${getShareChannelTag(channel)}...`}
						defaultValue={search}
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						enterKeyHint="search"
						onChange={(e: ChangeEvent<HTMLInputElement>) => {
							queueSearchPreload.maybeExecute(e.target.value);
						}}
						className="appearance-none"
					/>
					<InputGroupAddon align="inline-start">
						<LucideSearch aria-hidden="true" />
					</InputGroupAddon>
					<InputGroupAddon align="inline-end" className="hidden sm:flex">
						<Kbd>ctrl</Kbd>
						<Kbd>k</Kbd>
					</InputGroupAddon>
				</InputGroup>

				<Select<ShareFormatFilter>
					name="format"
					items={SHARE_FORMAT_ITEMS}
					value={format}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, searchType, value);
					}}
				>
					<SelectTrigger className="order-2 w-full sm:order-3" aria-label="Audio format">
						<SelectValue placeholder="Format" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{SHARE_FORMAT_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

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
		<section id="results" tabIndex={-1} className="mt-2 flex flex-col gap-2">
			{releases.length > 0 && (
				<ul>
					{releases.map((item, index) => (
						<SharedReleaseCard key={item.id} item={item} deferred={index >= 6} />
					))}
				</ul>
			)}

			<section className="mt-2 flex justify-center">
				{hasNextPage ? (
					<Button
						type="button"
						variant="outline"
						size="lg"
						onClick={() => fetchNextPage()}
						disabled={isFetchingNextPage}
					>
						{isFetchingNextPage ? "Loading..." : "Show more"}
					</Button>
				) : (
					<span className="text-sm text-muted-foreground">
						{releases.length === 0 ? "No releases found" : "No more results"}
					</span>
				)}
			</section>
		</section>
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

	const copyAllLinks = () => {
		navigator.clipboard.writeText(item.downloadLinks.map((l) => l.url).join("\n"));
		toast.success("Copied download links to clipboard");
	};

	return (
		<li
			className={
				deferred
					? "circle-item-deferred flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
					: "flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
			}
		>
			<div className="flex items-start justify-between gap-2 pb-1.5">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<h2 className="font-medium">{formatDisplayTitle(item)}</h2>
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
					{item.catalog && (
						<span className="font-mono text-xs text-muted-foreground">
							{item.catalog}
						</span>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-1.5">
					<Button
						type="button"
						size="sm"
						variant="link"
						nativeButton={false}
						render={
							<a href={item.discordLink} target="_blank" rel="noopener noreferrer" />
						}
					>
						Discord
					</Button>
					<Button type="button" size="sm" variant="outline" onClick={copyAllLinks}>
						<LucideCopy className="size-3" />
						Copy Links
					</Button>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-x-1 gap-y-1 pb-2 text-xs text-muted-foreground">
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

			<ul className="space-y-1 text-xs sm:text-sm">
				{item.downloadLinks.map((link) => (
					<li key={link.url} className="flex flex-wrap items-baseline gap-1.5">
						<Badge variant="outline" className="cursor-default font-mono text-[11px]">
							{link.label ?? link.host}
						</Badge>
						<a
							href={link.url}
							target="_blank"
							rel="noopener noreferrer"
							className="break-all text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground"
						>
							{link.url}
						</a>
					</li>
				))}
			</ul>

			{item.infoLinks.length > 0 && (
				<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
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

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}
		</li>
	);
}
