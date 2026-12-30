import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { Badge, badgeVariants } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { ResultListItem } from "@/components/results-list";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/tooltip";

import type { InfoLink, SharedDownloadLink } from "db/schema";

import { copyToClipboard } from "@/utils/clipboard";
import { formatDateDisplay } from "@/utils/date";
import { getRequestFormatLabel, getShareFormatLabel } from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type { RequestFormatKind } from "@/types/requests";
import type { ShareFormatKind } from "@/types/sharing";
import type { ReactNode } from "react";

import { useCachedImageLoad } from "@/hooks/use-cached-image";

export type ReleaseTitleFields = {
	title: string;
	artist: string | null;
	event: string | null;
	catalog: string | null;
	format: string | null;
	formatKind: ShareFormatKind | RequestFormatKind;
};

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

export function formatReleaseDisplayTitle(item: ReleaseTitleFields): string {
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
	if (item.formatKind !== "other" && item.formatKind !== "any") {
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

export function ReleaseFormatBadge({
	format,
	formatKind,
}: {
	format: string | null;
	formatKind: ShareFormatKind | RequestFormatKind;
}) {
	const label =
		format ?? (formatKind !== "other" ? getRequestFormatLabel(formatKind) || null : null);
	if (!label) return null;

	return (
		<Badge
			variant={formatKind === "lossless" ? "secondary" : "outline"}
			className="cursor-default"
		>
			{label}
		</Badge>
	);
}

export function CopyLinksButton({
	urls,
	successMessage,
	compact = false,
}: {
	urls: readonly string[];
	successMessage?: string;
	compact?: boolean;
}) {
	const message = successMessage ?? m.common_copied_links();
	return (
		<Button
			type="button"
			size="sm"
			variant="outline"
			className={compact ? "w-7 px-0" : "w-7 px-0 sm:w-auto sm:px-2.5"}
			title={compact ? m.common_copy_links() : undefined}
			onClick={() => void copyToClipboard(urls.join("\n"), message)}
		>
			<span className="iconify size-3 lucide--copy" aria-hidden="true" />
			<span className={compact ? "sr-only" : "sr-only sm:not-sr-only"}>
				{m.common_copy_links()}
			</span>
		</Button>
	);
}

function formatCheckedTooltip(link: SharedDownloadLink): {
	heading: string;
	detail?: string;
	checkedLabel?: string;
} {
	const checked = link.checkedAt ? formatDateDisplay(link.checkedAt) : null;
	const checkedLabel = checked?.label
		? m.sharing_link_checked({ date: checked.label })
		: undefined;

	switch (link.status) {
		case "dead":
			return {
				heading: m.sharing_link_dead(),
				detail: link.reason,
				checkedLabel,
			};
		case "alive":
			return {
				heading: m.sharing_link_alive(),
				checkedLabel,
			};
		case "unknown":
			return {
				heading: m.sharing_link_unknown(),
				detail: link.reason,
				checkedLabel,
			};
		default:
			return { heading: "" };
	}
}

export function ReleaseDownloadLinks({
	links,
	className,
}: {
	links: readonly SharedDownloadLink[];
	className?: string;
}) {
	return (
		<ul className={cn("mb-3 flex flex-wrap items-center gap-1.5", className)}>
			{links.map((link, idx) => {
				const label = link.label ?? link.host;

				if (!link.status) {
					return (
						<li key={`${link.url}-${idx}`}>
							<Badge
								variant="outline"
								render={
									<a href={link.url} target="_blank" rel="noopener noreferrer" />
								}
							>
								<DownloadHostIcon host={link.host} />
								{label}
							</Badge>
						</li>
					);
				}

				const isDead = link.status === "dead";
				const isAlive = link.status === "alive";
				const isUnknown = link.status === "unknown";
				const tip = formatCheckedTooltip(link);

				return (
					<li key={`${link.url}-${idx}`}>
						<Tooltip>
							<TooltipTrigger
								render={
									<a
										href={link.url}
										target="_blank"
										rel="noopener noreferrer"
										className={cn(
											badgeVariants({
												variant: isDead ? "destructive" : "outline",
											}),
										)}
									>
										<DownloadHostIcon host={link.host} />
										<span
											className={
												isDead ? "line-through opacity-80" : undefined
											}
										>
											{label}
										</span>
										{isAlive && (
											<span
												aria-hidden="true"
												className="size-1.5 shrink-0 rounded-full bg-emerald-500"
											/>
										)}
										{isDead && (
											<span
												aria-hidden="true"
												data-icon="inline-end"
												className="iconify size-3 shrink-0 lucide--link-2-off"
											/>
										)}
										{isUnknown && (
											<span
												aria-hidden="true"
												data-icon="inline-end"
												className="iconify size-3 shrink-0 text-amber-500 lucide--circle-help"
											/>
										)}
									</a>
								}
							/>
							<TooltipContent>
								<div className="flex flex-col gap-0.5">
									<span className="font-medium">{tip.heading}</span>
									{tip.detail && (
										<span className="text-muted-foreground">{tip.detail}</span>
									)}
									{tip.checkedLabel && (
										<span className="text-[11px] text-muted-foreground">
											{tip.checkedLabel}
										</span>
									)}
								</div>
							</TooltipContent>
						</Tooltip>
					</li>
				);
			})}
		</ul>
	);
}

export function InfoLinksRow({
	links,
	className,
}: {
	links: readonly InfoLink[];
	className?: string;
}) {
	if (links.length === 0) return null;

	return (
		<div
			className={cn(
				"flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-xs text-muted-foreground",
				className,
			)}
		>
			{links.map((link, idx) => (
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
	);
}

export function ReleaseDetailsFooter({
	notes,
	infoLinks,
}: {
	notes: string | null;
	infoLinks: readonly InfoLink[];
}) {
	return (
		<>
			{notes && (
				<p className="border-t border-border/60 py-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(notes)}
				</p>
			)}
			<InfoLinksRow links={infoLinks} />
		</>
	);
}

export function ReleaseCoverThumbnail({
	images,
	title,
	index,
	size = "md",
	variant = "thumbnail",
	priority = "default",
	onOpenLightbox,
}: {
	images: string[];
	title: string;
	index: number;
	size?: "xs" | "sm" | "md";
	variant?: "thumbnail" | "card";
	priority?: "default" | "modal";
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const coverSrc = images[0];
	const { imgRef, isLoaded, handleLoadOrError } = useCachedImageLoad(coverSrc ?? null);
	const isCoverLoading = Boolean(coverSrc && !isLoaded);
	const isCard = variant === "card";
	const isCompact = size === "xs";
	const dimension = isCard ? 320 : isCompact ? 48 : size === "sm" ? 96 : 128;
	const fetchPriority =
		priority === "modal"
			? undefined
			: isCard
				? index < 3
					? "high"
					: undefined
				: index === 0
					? "high"
					: undefined;
	const loading =
		priority === "modal" || isCard
			? index >= 6
				? "lazy"
				: undefined
			: index >= 2
				? "lazy"
				: undefined;

	return (
		<button
			type="button"
			onClick={() => onOpenLightbox(images, title)}
			aria-label={m.sharing_view_covers_aria({ count: images.length, title })}
			className={cn(
				"relative block aspect-square shrink-0 cursor-pointer overflow-hidden bg-muted focus-visible:outline-2 focus-visible:outline-ring",
				isCard
					? "w-full border-b border-border focus-visible:-outline-offset-2"
					: cn(
							"rounded-md border border-border",
							isCompact
								? "size-12"
								: cn(
										"mx-auto w-full max-w-64 sm:mx-0",
										size === "sm" ? "sm:size-24" : "sm:size-32",
									),
						),
			)}
		>
			{isCoverLoading && (
				<div
					className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted"
					aria-hidden="true"
				>
					<span
						className={cn(
							"iconify animate-spin text-muted-foreground lucide--loader-2",
							isCompact ? "size-3" : "size-4",
						)}
						aria-hidden="true"
					/>
				</div>
			)}
			<img
				ref={imgRef}
				src={coverSrc}
				alt=""
				width={dimension}
				height={dimension}
				decoding="async"
				fetchPriority={fetchPriority}
				loading={loading}
				onLoad={handleLoadOrError}
				onError={handleLoadOrError}
				className={`block size-full object-cover transition-opacity duration-150 ${
					isCoverLoading ? "opacity-0" : "opacity-100"
				}`}
			/>
			{images.length > 1 && (
				<span
					className={cn(
						"pointer-events-none absolute inline-flex items-center gap-0.5 bg-background/85 font-medium text-foreground backdrop-blur-xs",
						isCompact
							? "right-0.5 bottom-0.5 rounded-xs px-1 text-[9px] leading-3.5"
							: "right-1 bottom-1 px-1 py-0.5 text-[10px]",
					)}
				>
					<span
						className={cn("iconify lucide--images", isCompact ? "size-2" : "size-2.5")}
						aria-hidden="true"
					/>
					{images.length}
				</span>
			)}
		</button>
	);
}

export function ReleaseCardLayout({
	images,
	title,
	index,
	deferred,
	showCovers,
	onOpenLightbox,
	children,
}: {
	images: string[];
	title: string;
	index: number;
	deferred?: boolean;
	showCovers: boolean;
	onOpenLightbox: (images: string[], title: string) => void;
	children: ReactNode;
}) {
	const hasCover = showCovers && images.length > 0;

	return (
		<ResultListItem deferred={deferred}>
			{hasCover ? (
				<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
					<ReleaseCoverThumbnail
						images={images}
						title={title}
						index={index}
						size="md"
						onOpenLightbox={onOpenLightbox}
					/>
					<div className="min-w-0 flex-1">{children}</div>
				</div>
			) : (
				children
			)}
		</ResultListItem>
	);
}
