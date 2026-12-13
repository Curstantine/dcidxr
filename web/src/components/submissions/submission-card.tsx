import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { ResultListItem } from "@/components/results-list";

import type { SubmissionItem } from "@/queries/submissions";

import { copyToClipboard } from "@/utils/clipboard";
import { formatDateDisplay } from "@/utils/date";
import { getShareChannelTag, getShareFormatLabel, getSubmissionStatusLabel } from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import { useCachedImageLoad } from "@/hooks/use-cached-image";

const STATUS_BADGE_VARIANT: Record<
	SubmissionItem["status"],
	"default" | "secondary" | "destructive" | "outline"
> = {
	pending: "outline",
	approved: "secondary",
	rejected: "destructive",
};

type SubmissionCardProps = {
	item: SubmissionItem;
	index: number;
	deferred?: boolean;
	showCovers: boolean;
	isAdmin: boolean;
	onEditPending: (item: SubmissionItem) => void;
	onWithdrawPending: (item: SubmissionItem) => void;
	onQuickApprove: (item: SubmissionItem) => void;
	onReject: (item: SubmissionItem) => void;
	onOpenLightbox: (images: string[], title: string) => void;
};

export function SubmissionCard({
	item,
	index,
	deferred,
	showCovers,
	isAdmin,
	onEditPending,
	onWithdrawPending,
	onQuickApprove,
	onReject,
	onOpenLightbox,
}: SubmissionCardProps) {
	const created = formatDateDisplay(item.createdAt);
	const reviewed = item.reviewedAt ? formatDateDisplay(item.reviewedAt) : null;
	const coverSrc = item.images[0];
	const hasCover = showCovers && Boolean(coverSrc);
	const { imgRef, isLoaded, handleLoadOrError } = useCachedImageLoad(hasCover ? coverSrc : null);
	const isCoverLoading = Boolean(hasCover && coverSrc && !isLoaded);
	const isPending = item.status === "pending";

	const cardContent = (
		<>
			<div className="flex flex-wrap items-start justify-between gap-2 pb-1">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<h2 className="font-medium">
						{item.catalog && (
							<span className="text-muted-foreground">[{item.catalog}] </span>
						)}
						{item.title}
					</h2>
					<Badge variant="outline" className="font-mono">
						{getShareChannelTag(item.channel)}
					</Badge>
					<Badge variant={STATUS_BADGE_VARIANT[item.status]}>
						{getSubmissionStatusLabel(item.status)}
					</Badge>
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

				<div className="flex shrink-0 flex-wrap items-center gap-1">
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

					{isPending && isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={`Edit ${item.title}`}
								title="Edit"
								onClick={() => onEditPending(item)}
							>
								<span className="iconify lucide--pencil" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="default"
								aria-label={`Approve ${item.title}`}
								title="Approve"
								onClick={() => onQuickApprove(item)}
							>
								<span className="iconify lucide--check" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={`Reject ${item.title}`}
								title="Reject"
								onClick={() => onReject(item)}
							>
								<span className="iconify lucide--x" aria-hidden="true" />
							</Button>
						</>
					)}

					{isPending && !isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={`Edit ${item.title}`}
								title="Edit"
								onClick={() => onEditPending(item)}
							>
								<span className="iconify lucide--pencil" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={`Withdraw ${item.title}`}
								title="Withdraw"
								onClick={() => onWithdrawPending(item)}
							>
								<span className="iconify lucide--trash-2" aria-hidden="true" />
							</Button>
						</>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1 pb-2 text-xs text-muted-foreground">
				{created.label && (
					<span>
						Submitted <time dateTime={created.iso}>{created.label}</time>
					</span>
				)}
				{isAdmin ? (
					<>
						<span>•</span>
						<span>
							by{" "}
							<span className="text-foreground">
								{item.submittedBy
									? `${item.submittedBy.name}${item.submittedBy.email ? ` (${item.submittedBy.email})` : ""}`
									: "Deleted user"}
							</span>
						</span>
						{item.isAnonymous && (
							<Badge variant="outline" className="ml-1">
								Anonymous
							</Badge>
						)}
					</>
				) : (
					<>
						<span>•</span>
						<span>
							Posting as{" "}
							<span className="text-foreground">
								{item.isAnonymous ? "Anonymous" : (item.submittedBy?.name ?? "You")}
							</span>
						</span>
					</>
				)}
				{item.artist && (
					<>
						<span>•</span>
						<span>Artist: {item.artist}</span>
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

			{item.status !== "pending" && (
				<div className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
					<div>
						{item.status === "approved" ? "Approved" : "Rejected"}
						{item.reviewedBy ? ` by ${item.reviewedBy.name}` : ""}
						{reviewed?.label ? (
							<>
								{" "}
								on <time dateTime={reviewed.iso}>{reviewed.label}</time>
							</>
						) : null}
					</div>
					{item.reviewNote && (
						<p className="border border-border/60 bg-muted/40 px-2.5 py-1.5 whitespace-pre-line text-foreground">
							{item.reviewNote}
						</p>
					)}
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
						onClick={() => onOpenLightbox(item.images, item.title)}
						aria-label={`View ${item.images.length} cover image${item.images.length === 1 ? "" : "s"} for ${item.title}`}
						className="relative mx-auto aspect-square w-full max-w-64 shrink-0 cursor-pointer overflow-hidden border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:mx-0 sm:size-24"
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
							width={96}
							height={96}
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
