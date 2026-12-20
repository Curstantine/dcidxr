import { Link } from "@tanstack/react-router";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { ResultListItem } from "@/components/results-list";
import { AdminCardActions } from "@/components/search-bar";
import {
	formatReleaseDisplayTitle,
	InfoLinksRow,
	ReleaseCoverThumbnail,
	ReleaseFormatBadge,
} from "@/components/sharing/release-card-parts";

import type { UploadRequestItem } from "@/queries/requests";

import { formatDateDisplay } from "@/utils/date";
import { getRequestStatusLabel, getShareChannelTag } from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

const STATUS_BADGE_VARIANT: Record<
	UploadRequestItem["status"],
	"default" | "secondary" | "outline"
> = {
	open: "outline",
	fulfilled: "secondary",
};

type UploadRequestCardProps = {
	item: UploadRequestItem;
	index: number;
	deferred?: boolean;
	showCovers: boolean;
	isAdmin: boolean;
	onFulfill: (item: UploadRequestItem) => void;
	onEdit: (item: UploadRequestItem) => void;
	onDelete: (item: UploadRequestItem) => void;
	onOpenLightbox: (images: string[], title: string) => void;
};

export function UploadRequestCard({
	item,
	index,
	deferred,
	showCovers,
	isAdmin,
	onFulfill,
	onEdit,
	onDelete,
	onOpenLightbox,
}: UploadRequestCardProps) {
	const created = formatDateDisplay(item.createdAt);
	const fulfilled = item.fulfilledAt ? formatDateDisplay(item.fulfilledAt) : null;
	const displayTitle = formatReleaseDisplayTitle(item);
	const hasCover = showCovers && item.images.length > 0;
	const isOpen = item.status === "open";
	const canModify = isAdmin || (item.isOwner && isOpen);

	const requesterLabel = item.isAnonymous
		? isAdmin
			? item.requestedBy
				? `${item.requestedBy.name}${item.requestedBy.email ? ` (${item.requestedBy.email})` : ""}`
				: "Deleted user"
			: item.isOwner
				? "You"
				: "Anonymous"
		: item.requestedBy
			? isAdmin && item.requestedBy.email
				? `${item.requestedBy.name} (${item.requestedBy.email})`
				: item.requestedBy.name
			: "Deleted user";

	const cardContent = (
		<>
			<div className="flex flex-wrap items-start justify-between gap-2 pb-1">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<h2 className="font-medium">
						{item.catalog && (
							<span className="text-muted-foreground">[{item.catalog}] </span>
						)}
						{displayTitle}
					</h2>
					<Badge variant={STATUS_BADGE_VARIANT[item.status]} className="cursor-default">
						{getRequestStatusLabel(item.status)}
					</Badge>
					{isOpen && item.pendingSubmissionsCount > 0 && (
						<Badge variant="outline" className="cursor-default">
							{item.pendingSubmissionsCount} pending
						</Badge>
					)}
					{item.event && (
						<Badge variant="outline" className="cursor-default">
							{item.event}
						</Badge>
					)}
					<ReleaseFormatBadge format={item.format} formatKind={item.formatKind} />
				</div>

				<div className="flex shrink-0 flex-wrap items-center gap-1">
					{isOpen && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="w-7 px-0 sm:w-auto sm:px-2.5"
							aria-label={`Fulfill ${displayTitle}`}
							title={isAdmin ? "Fulfill and publish release" : "Fulfill request"}
							onClick={() => onFulfill(item)}
						>
							<span className="iconify size-3 lucide--upload" aria-hidden="true" />
							<span className="sr-only sm:not-sr-only">Fulfill</span>
						</Button>
					)}
					{canModify && (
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
				{created.label && (
					<span>
						Requested <time dateTime={created.iso}>{created.label}</time>
					</span>
				)}
				<span>•</span>
				<span>by {requesterLabel}</span>
				{item.isAnonymous && (isAdmin || item.isOwner) && (
					<Badge variant="outline" className="ml-0.5 cursor-default">
						Anonymous
					</Badge>
				)}
				{item.genre && (
					<>
						<span>•</span>
						<span>Genre: {item.genre}</span>
					</>
				)}
			</div>

			{item.status === "fulfilled" && item.fulfilledRelease && (
				<div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
						<span
							className="iconify size-3 shrink-0 text-muted-foreground lucide--check-circle-2"
							aria-hidden="true"
						/>
						<Badge variant="outline" className="font-mono">
							{getShareChannelTag(item.fulfilledRelease.channel)}
						</Badge>
						<span className="truncate font-medium text-foreground">
							{item.fulfilledRelease.catalog && (
								<span className="text-muted-foreground">
									[{item.fulfilledRelease.catalog}]{" "}
								</span>
							)}
							{formatReleaseDisplayTitle(item.fulfilledRelease)}
						</span>
						{fulfilled?.label && (
							<span className="text-muted-foreground">
								on <time dateTime={fulfilled.iso}>{fulfilled.label}</time>
							</span>
						)}
					</div>
					<Link
						to={`/${item.fulfilledRelease.channel}`}
						search={{
							searchType: "all",
							format: "all",
							linkStatus: "all",
							releaseId: item.fulfilledRelease.id,
						}}
						className="shrink-0 font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:text-primary"
					>
						View release
					</Link>
				</div>
			)}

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
