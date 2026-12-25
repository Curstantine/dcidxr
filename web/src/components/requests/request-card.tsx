import { Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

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
import { renderRichMessage } from "@/utils/rich-text";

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
				: m.common_deleted_user()
			: item.isOwner
				? m.common_you()
				: m.common_anonymous()
		: item.requestedBy
			? isAdmin && item.requestedBy.email
				? `${item.requestedBy.name} (${item.requestedBy.email})`
				: item.requestedBy.name
			: m.common_deleted_user();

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
							{m.requests_pending_count({ count: item.pendingSubmissionsCount })}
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
							aria-label={m.requests_fulfill_aria({ title: displayTitle })}
							title={
								isAdmin
									? m.requests_fulfill_publish_title()
									: m.requests_fulfill_request_title()
							}
							onClick={() => onFulfill(item)}
						>
							<span className="iconify size-3 lucide--upload" aria-hidden="true" />
							<span className="sr-only sm:not-sr-only">{m.requests_fulfill()}</span>
						</Button>
					)}
					{canModify && (
						<AdminCardActions
							onEdit={() => onEdit(item)}
							editLabel={m.common_edit_item({ name: displayTitle })}
							onDelete={() => onDelete(item)}
							deleteLabel={m.common_delete_item({ name: displayTitle })}
						/>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1 pb-2 text-xs text-muted-foreground">
				{created.label && (
					<span>
						{renderRichMessage(m.requests_requested_on({ date: created.label }), {
							date: (children) => <time dateTime={created.iso}>{children}</time>,
						})}
					</span>
				)}
				<span>•</span>
				<span>{m.common_by_author({ name: requesterLabel })}</span>
				{item.isAnonymous && (isAdmin || item.isOwner) && (
					<Badge variant="outline" className="ml-0.5 cursor-default">
						{m.common_anonymous()}
					</Badge>
				)}
				{item.genre && (
					<>
						<span>•</span>
						<span>{m.common_genre_value({ genre: item.genre })}</span>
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
								{renderRichMessage(
									m.requests_fulfilled_on({ date: fulfilled.label }),
									{
										date: (children) => (
											<time dateTime={fulfilled.iso}>{children}</time>
										),
									},
								)}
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
						{m.requests_view_release()}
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
