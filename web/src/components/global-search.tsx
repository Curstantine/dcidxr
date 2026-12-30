import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
	lazy,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent,
	Suspense,
	type SubmitEvent,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/empty";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/components/input-group";
import {
	formatReleaseDisplayTitle,
	ReleaseCoverThumbnail,
	ReleaseFormatBadge,
} from "@/components/sharing/release-card-parts";
import { StatusIndicator } from "@/components/status-indicator";

import { globalSearchQueryOptions } from "@/queries/global-search";

import { formatDateDisplay } from "@/utils/date";
import { getShareChannelHeading, getShareChannelTag } from "@/utils/grammar";

import type {
	GlobalSearchCircleItem,
	GlobalSearchCounts,
	GlobalSearchScope,
	GlobalSearchSharingItem,
} from "@/types/global-search";
import type { ShareChannel } from "@/types/sharing";

import { useShowCovers } from "@/hooks/use-show-covers";

const ImageLightbox = lazy(() =>
	import("@/components/image-lightbox").then((m) => ({
		default: m.ImageLightbox,
	})),
);

const EMPTY_COUNTS: GlobalSearchCounts = {
	collections: 0,
	upload: 0,
	ost: 0,
	misc: 0,
};

const SHARE_CHANNELS: readonly ShareChannel[] = ["upload", "ost", "misc"];

function shouldCloseOnLinkClick(e: MouseEvent<HTMLAnchorElement>): boolean {
	return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

function formatTabCount(count: number): string {
	return count > 999 ? "999+" : String(count);
}

export function GlobalSearchTrigger({
	canAccessCollections = false,
}: {
	canAccessCollections?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [scope, setScope] = useState<GlobalSearchScope>("all");

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (
				e.key.toLowerCase() === "k" &&
				(e.ctrlKey || e.metaKey) &&
				e.shiftKey &&
				!e.altKey
			) {
				if (document.querySelector('dialog[open], [role="dialog"]')) {
					return;
				}
				e.preventDefault();
				setOpen(true);
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, []);

	const effectiveScope: GlobalSearchScope =
		!canAccessCollections && scope === "collections" ? "all" : scope;

	return (
		<>
			<Button
				type="button"
				size="icon-sm"
				variant="ghost"
				aria-label={m.global_search_trigger_aria()}
				title={m.global_search_trigger_aria()}
				onClick={() => setOpen(true)}
			>
				<span className="iconify size-3.5 lucide--search" aria-hidden="true" />
			</Button>

			{open && (
				<GlobalSearchDialog
					open={open}
					canAccessCollections={canAccessCollections}
					searchQuery={searchQuery}
					onSearchQueryChange={setSearchQuery}
					scope={effectiveScope}
					onScopeChange={setScope}
					onClose={() => setOpen(false)}
				/>
			)}
		</>
	);
}

function GlobalSearchDialog({
	open,
	canAccessCollections,
	searchQuery,
	onSearchQueryChange,
	scope,
	onScopeChange,
	onClose,
}: {
	open: boolean;
	canAccessCollections: boolean;
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	scope: GlobalSearchScope;
	onScopeChange: (scope: GlobalSearchScope) => void;
	onClose: () => void;
}) {
	const inputId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [showCovers] = useShowCovers();
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);
	const [immediateQuery, setImmediateQuery] = useState<string | null>(null);
	const [debouncedQuery, debouncer] = useDebouncedValue(searchQuery, { wait: 250 }, (state) => ({
		isPending: state.isPending,
	}));

	const handleOpenLightbox = useCallback((images: string[], title: string) => {
		setLightbox({ title, images, index: 0 });
	}, []);

	useEffect(() => {
		if (open) {
			const el = inputRef.current;
			if (el && el.value.length > 0) {
				el.select();
			}
		}
	}, [open]);

	const effectiveImmediateQuery =
		immediateQuery !== null && immediateQuery === debouncedQuery ? null : immediateQuery;
	const activeQuery = (effectiveImmediateQuery ?? debouncedQuery).trim();
	const hasInput = searchQuery.trim().length > 0;
	const hasQuery = activeQuery.length > 0;

	const query = useQuery({
		...globalSearchQueryOptions(activeQuery, scope),
		enabled: open && hasQuery,
	});

	const effectiveCanAccessCollections = query.data?.canAccessCollections ?? canAccessCollections;
	const counts = hasQuery ? (query.data?.counts ?? EMPTY_COUNTS) : EMPTY_COUNTS;
	const totalCount =
		(effectiveCanAccessCollections ? counts.collections : 0) +
		counts.upload +
		counts.ost +
		counts.misc;

	const isDebouncing = hasInput && effectiveImmediateQuery === null && debouncer.state.isPending;
	const isFetching = hasQuery && (query.isFetching || isDebouncing);
	const isInitialLoading = hasQuery && query.isPending && !query.data;

	const circles = hasQuery ? (query.data?.circles ?? []) : [];
	const releases = hasQuery ? (query.data?.releases ?? []) : [];
	const showSharingCovers = showCovers && releases.some((release) => release.images.length > 0);
	const showCirclesSection =
		effectiveCanAccessCollections &&
		(scope === "all" || scope === "collections") &&
		circles.length > 0;
	const showSharingSection = scope !== "collections" && releases.length > 0;
	const isEmptyResult =
		hasQuery &&
		!isInitialLoading &&
		!query.isError &&
		!showCirclesSection &&
		!showSharingSection;

	const [announcedSummary, setAnnouncedSummary] = useState("");
	useEffect(() => {
		if (!hasQuery || isFetching || query.isError || !query.data) return;

		const timer = setTimeout(() => {
			setAnnouncedSummary(m.global_search_results_summary({ count: totalCount }));
		}, 200);
		return () => clearTimeout(timer);
	}, [hasQuery, isFetching, query.isError, query.data, totalCount]);

	const handleSubmit = (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		setImmediateQuery(searchQuery);
	};

	const handleClear = () => {
		onSearchQueryChange("");
		setImmediateQuery(null);
		inputRef.current?.focus();
	};

	const handleNavigateClick = (e: MouseEvent<HTMLAnchorElement>) => {
		if (shouldCloseOnLinkClick(e)) {
			onClose();
		}
	};

	const tabs: Array<{ key: GlobalSearchScope; label: string; count: number }> = [
		{ key: "all", label: m.common_all(), count: totalCount },
		...(effectiveCanAccessCollections
			? [
					{
						key: "collections" as const,
						label: m.nav_collections(),
						count: counts.collections,
					},
				]
			: []),
		{ key: "upload", label: m.nav_upload(), count: counts.upload },
		{ key: "ost", label: m.nav_ost(), count: counts.ost },
		{ key: "misc", label: m.nav_misc(), count: counts.misc },
	];

	const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | null = null;
		if (e.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
		else if (e.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
		else if (e.key === "Home") nextIndex = 0;
		else if (e.key === "End") nextIndex = tabs.length - 1;
		if (nextIndex === null) return;
		e.preventDefault();
		onScopeChange(tabs[nextIndex].key);
		e.currentTarget.parentElement
			?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
			[nextIndex]?.focus();
	};

	const sharingCountForScope =
		scope === "upload" || scope === "ost" || scope === "misc"
			? counts[scope]
			: counts.upload + counts.ost + counts.misc;

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen, eventDetails) => {
				if (!nextOpen) {
					if (
						lightbox !== null &&
						(eventDetails.reason === "escape-key" ||
							eventDetails.reason === "outside-press")
					) {
						eventDetails.cancel();
						return;
					}
					onClose();
				}
			}}
		>
			<DialogContent
				initialFocus={inputRef}
				className="flex max-h-[85dvh] flex-col gap-3 sm:max-w-2xl"
			>
				<DialogHeader>
					<DialogTitle>{m.global_search_title()}</DialogTitle>
					<DialogDescription>
						{canAccessCollections
							? m.global_search_description_all()
							: m.global_search_description_sharing()}
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={handleSubmit} role="search" className="shrink-0">
					<label htmlFor={inputId} className="sr-only">
						{m.global_search_input_label()}
					</label>
					<InputGroup>
						<InputGroupInput
							id={inputId}
							ref={inputRef}
							type="search"
							name="global-search"
							value={searchQuery}
							onChange={(e) => {
								setImmediateQuery(null);
								onSearchQueryChange(e.target.value);
							}}
							placeholder={
								canAccessCollections
									? m.global_search_placeholder_all()
									: m.global_search_placeholder_sharing()
							}
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							enterKeyHint="search"
							className="appearance-none"
						/>
						<InputGroupAddon align="inline-start">
							<span
								className={cn(
									"iconify size-4",
									isFetching ? "animate-spin lucide--loader-2" : "lucide--search",
								)}
								aria-hidden="true"
							/>
						</InputGroupAddon>
						{searchQuery.length > 0 && (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label={m.global_search_clear_aria()}
									onClick={handleClear}
								>
									<span
										className="iconify size-3.5 lucide--x"
										aria-hidden="true"
									/>
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				</form>

				<div
					role="tablist"
					aria-label={m.global_search_tabs_aria()}
					className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border"
				>
					{tabs.map((tab, idx) => {
						const active = scope === tab.key;
						return (
							<button
								key={tab.key}
								type="button"
								role="tab"
								aria-selected={active}
								tabIndex={active ? 0 : -1}
								onClick={() => onScopeChange(tab.key)}
								onKeyDown={(e) => handleTabKeyDown(e, idx)}
								className={cn(
									"relative inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
									active
										? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								<span>{tab.label}</span>
								{hasQuery && query.data && (
									<span
										className={cn(
											"text-[11px] font-normal tabular-nums",
											active ? "text-foreground/70" : "text-muted-foreground",
										)}
									>
										[{formatTabCount(tab.count)}]
									</span>
								)}
							</button>
						);
					})}
				</div>

				<div aria-live="polite" aria-atomic="true" className="sr-only">
					{hasQuery ? announcedSummary : ""}
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
					{!hasQuery && (
						<Empty className="py-8 md:py-8">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<span className="iconify lucide--search" aria-hidden="true" />
								</EmptyMedia>
								<EmptyTitle className="text-xs">
									{m.global_search_idle_title()}
								</EmptyTitle>
								<EmptyDescription className="max-w-md">
									{m.global_search_idle_hint()}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}

					{isInitialLoading && (
						<div
							role="progressbar"
							aria-label={m.common_loading()}
							className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"
						>
							<span
								className="iconify size-4 animate-spin lucide--loader-2"
								aria-hidden="true"
							/>
							<span>{m.common_loading()}</span>
						</div>
					)}

					{hasQuery && query.isError && (
						<div className="flex flex-col items-center gap-2 py-8 text-center">
							<p className="text-xs text-destructive">{m.global_search_error()}</p>
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={() => void query.refetch()}
							>
								{m.common_retry()}
							</Button>
						</div>
					)}

					{isEmptyResult && (
						<Empty className="py-8 md:py-8">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<span className="iconify lucide--search-x" aria-hidden="true" />
								</EmptyMedia>
								<EmptyDescription>
									{m.global_search_empty({ query: activeQuery })}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}

					{(showCirclesSection || showSharingSection) && (
						<div className="flex flex-col gap-4">
							{showCirclesSection && (
								<section className="space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<h2 className="text-xs font-medium text-foreground">
											{m.nav_collections()}{" "}
											<span className="text-muted-foreground tabular-nums">
												[{formatTabCount(counts.collections)}]
											</span>
										</h2>
										<Link
											to="/"
											search={{ search: activeQuery }}
											onClick={handleNavigateClick}
											className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
										>
											{m.global_search_view_all({
												target: m.nav_collections(),
											})}
										</Link>
									</div>
									<ul
										role="list"
										className="divide-y divide-border overflow-hidden rounded-md border border-border"
									>
										{circles.map((circle) => (
											<GlobalSearchCircleRow
												key={circle.id}
												item={circle}
												onNavigateClick={handleNavigateClick}
											/>
										))}
									</ul>
								</section>
							)}

							{showSharingSection && (
								<section className="space-y-1.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<h2 className="text-xs font-medium text-foreground">
											{scope === "all"
												? m.global_search_sharing_heading()
												: getShareChannelTag(scope)}{" "}
											<span className="text-muted-foreground tabular-nums">
												[{formatTabCount(sharingCountForScope)}]
											</span>
										</h2>
										{scope === "all" ? (
											<div className="flex flex-wrap items-center gap-2">
												{SHARE_CHANNELS.filter((ch) => counts[ch] > 0).map(
													(ch) => (
														<Link
															key={ch}
															to={`/${ch}`}
															search={{ search: activeQuery }}
															onClick={handleNavigateClick}
															className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
														>
															{m.global_search_view_all({
																target: getShareChannelHeading(ch),
															})}
														</Link>
													),
												)}
											</div>
										) : (
											<Link
												to={`/${scope}`}
												search={{ search: activeQuery }}
												onClick={handleNavigateClick}
												className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
											>
												{m.global_search_view_all({
													target: getShareChannelHeading(scope),
												})}
											</Link>
										)}
									</div>
									<ul
										role="list"
										className="divide-y divide-border overflow-hidden rounded-md border border-border"
									>
										{releases.map((release, index) => (
											<GlobalSearchSharingRow
												key={release.id}
												item={release}
												index={index}
												showCoverSlot={showSharingCovers}
												onOpenLightbox={handleOpenLightbox}
												onNavigateClick={handleNavigateClick}
											/>
										))}
									</ul>
								</section>
							)}
						</div>
					)}
				</div>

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
			</DialogContent>
		</Dialog>
	);
}

function GlobalSearchCircleRow({
	item,
	onNavigateClick,
}: {
	item: GlobalSearchCircleItem;
	onNavigateClick: (e: MouseEvent<HTMLAnchorElement>) => void;
}) {
	return (
		<li>
			<Link
				to="/"
				search={{ circleId: item.id }}
				onClick={onNavigateClick}
				className="flex items-start px-3 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
			>
				<div className="min-w-0 flex-1 space-y-0.5">
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="truncate text-xs font-medium text-foreground">
							{item.name}
						</span>
						<StatusIndicator status={item.status} statusText={item.statusText} />
					</div>
					<div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
						<span>{m.global_search_release_count({ count: item.releaseCount })}</span>
					</div>
				</div>
			</Link>
		</li>
	);
}

function GlobalSearchSharingRow({
	item,
	index,
	showCoverSlot,
	onOpenLightbox,
	onNavigateClick,
}: {
	item: GlobalSearchSharingItem;
	index: number;
	showCoverSlot: boolean;
	onOpenLightbox: (images: string[], title: string) => void;
	onNavigateClick: (e: MouseEvent<HTMLAnchorElement>) => void;
}) {
	const created = formatDateDisplay(item.createdAt);
	const displayTitle = formatReleaseDisplayTitle(item);

	return (
		<li className="flex items-start transition-colors focus-within:bg-accent/60 hover:bg-accent/60">
			{showCoverSlot && (
				<div className="shrink-0 py-2 pl-3">
					{item.images.length > 0 ? (
						<ReleaseCoverThumbnail
							images={item.images}
							title={displayTitle}
							index={index}
							size="xs"
							priority="modal"
							onOpenLightbox={onOpenLightbox}
						/>
					) : (
						<div
							aria-hidden="true"
							className="flex size-12 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
						>
							<span className="iconify size-4 lucide--image" aria-hidden="true" />
						</div>
					)}
				</div>
			)}
			<Link
				to={`/${item.channel}`}
				search={{ releaseId: item.id }}
				onClick={onNavigateClick}
				className={cn(
					"min-w-0 flex-1 space-y-1 py-2 pr-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
					showCoverSlot ? "pl-2.5" : "pl-3",
				)}
			>
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant="outline" className="shrink-0 font-mono">
						{getShareChannelTag(item.channel)}
					</Badge>
					<span className="text-xs font-medium text-foreground">
						{item.catalog && (
							<span className="text-muted-foreground">[{item.catalog}] </span>
						)}
						{displayTitle}
					</span>
					<ReleaseFormatBadge format={item.format} formatKind={item.formatKind} />
					{item.linkStatus === "dead" && (
						<Badge variant="destructive">{m.sharing_dead_links()}</Badge>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
					{item.event && (
						<>
							<span>{item.event}</span>
							{(created.label || item.authorName || item.genre) && (
								<span aria-hidden="true">•</span>
							)}
						</>
					)}
					{created.label && <time dateTime={created.iso}>{created.label}</time>}
					{item.authorName && (
						<>
							{created.label && <span aria-hidden="true">•</span>}
							<span>{m.common_by_author({ name: item.authorName })}</span>
						</>
					)}
					{item.genre && (
						<>
							{(created.label || item.authorName) && (
								<span aria-hidden="true">•</span>
							)}
							<span>{m.common_genre_value({ genre: item.genre })}</span>
						</>
					)}
				</div>
			</Link>
		</li>
	);
}
