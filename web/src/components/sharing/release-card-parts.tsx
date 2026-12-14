import { cn } from "cn";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";

import type { InfoLink } from "db/schema";

import { copyToClipboard } from "@/utils/clipboard";
import { getShareFormatLabel } from "@/utils/grammar";

import type { ShareFormatKind } from "@/types/sharing";

import { useCachedImageLoad } from "@/hooks/use-cached-image";

export function ReleaseFormatBadge({
	format,
	formatKind,
}: {
	format: string | null;
	formatKind: ShareFormatKind;
}) {
	const label = format ?? (formatKind !== "other" ? getShareFormatLabel(formatKind) : null);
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
	successMessage = "Copied download links to clipboard",
}: {
	urls: readonly string[];
	successMessage?: string;
}) {
	return (
		<Button
			type="button"
			size="sm"
			variant="outline"
			className="w-7 px-0 sm:w-auto sm:px-2.5"
			onClick={() => void copyToClipboard(urls.join("\n"), successMessage)}
		>
			<span className="iconify size-3 lucide--copy" aria-hidden="true" />
			<span className="sr-only sm:not-sr-only">Copy Links</span>
		</Button>
	);
}

export function ReleaseDownloadLinks({
	links,
}: {
	links: readonly { label: string | null; host: string; url: string }[];
}) {
	return (
		<ul className="mb-3 flex flex-wrap items-center gap-1.5">
			{links.map((link, idx) => (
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

export function ReleaseCoverThumbnail({
	images,
	title,
	index,
	size = "md",
	onOpenLightbox,
}: {
	images: string[];
	title: string;
	index: number;
	size?: "sm" | "md";
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const coverSrc = images[0];
	const { imgRef, isLoaded, handleLoadOrError } = useCachedImageLoad(coverSrc ?? null);
	const isCoverLoading = Boolean(coverSrc && !isLoaded);
	const dimension = size === "sm" ? 96 : 128;

	return (
		<button
			type="button"
			onClick={() => onOpenLightbox(images, title)}
			aria-label={`View ${images.length} cover image${images.length === 1 ? "" : "s"} for ${title}`}
			className={cn(
				"relative mx-auto aspect-square w-full max-w-64 shrink-0 cursor-pointer overflow-hidden border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:mx-0",
				size === "sm" ? "sm:size-24" : "sm:size-32",
			)}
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
				width={dimension}
				height={dimension}
				decoding="async"
				fetchPriority={index === 0 ? "high" : undefined}
				loading={index >= 2 ? "lazy" : undefined}
				onLoad={handleLoadOrError}
				onError={handleLoadOrError}
				className={`size-full object-cover transition-opacity duration-150 ${
					isCoverLoading ? "opacity-0" : "opacity-100"
				}`}
			/>
			{images.length > 1 && (
				<span className="pointer-events-none absolute right-1 bottom-1 inline-flex items-center gap-0.5 bg-background/85 px-1 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-xs">
					<span className="iconify size-2.5 lucide--images" aria-hidden="true" />
					{images.length}
				</span>
			)}
		</button>
	);
}
