import { Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { ResultListItem } from "@/components/results-list";
import {
	CopyLinksButton,
	formatReleaseDisplayTitle,
	InfoLinksRow,
	ReleaseCoverThumbnail,
	ReleaseDownloadLinks,
	ReleaseFormatBadge,
} from "@/components/sharing/release-card-parts";

import type { SubmissionItem } from "@/queries/submissions";

import { formatDateDisplay } from "@/utils/date";
import { getShareChannelTag, getSubmissionStatusLabel } from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";
import { renderRichMessage } from "@/utils/rich-text";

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
	const displayTitle = formatReleaseDisplayTitle(item);
	const hasCover = showCovers && item.images.length > 0;
	const isPending = item.status === "pending";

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
					<ReleaseFormatBadge format={item.format} formatKind={item.formatKind} />
				</div>

				<div className="flex shrink-0 flex-wrap items-center gap-1">
					<CopyLinksButton urls={item.downloadLinks.map((l) => l.url)} />

					{isPending && isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={m.common_edit_item({ name: displayTitle })}
								title={m.common_edit()}
								onClick={() => onEditPending(item)}
							>
								<span className="iconify lucide--pencil" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="default"
								aria-label={m.submissions_approve_aria({ title: displayTitle })}
								title={m.submissions_approve()}
								onClick={() => onQuickApprove(item)}
							>
								<span className="iconify lucide--check" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={m.submissions_reject_aria({ title: displayTitle })}
								title={m.submissions_reject()}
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
								aria-label={m.common_edit_item({ name: displayTitle })}
								title={m.common_edit()}
								onClick={() => onEditPending(item)}
							>
								<span className="iconify lucide--pencil" aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={m.submissions_withdraw_aria({ title: displayTitle })}
								title={m.submissions_withdraw()}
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
						{renderRichMessage(m.submissions_submitted_on({ date: created.label }), {
							date: (children) => <time dateTime={created.iso}>{children}</time>,
						})}
					</span>
				)}
				{isAdmin ? (
					<>
						<span>•</span>
						<span>
							{renderRichMessage(
								m.common_by_author_rich({
									name: item.submittedBy
										? `${item.submittedBy.name}${item.submittedBy.email ? ` (${item.submittedBy.email})` : ""}`
										: m.common_deleted_user(),
								}),
								{
									author: (children) => (
										<span className="text-foreground">{children}</span>
									),
								},
							)}
						</span>
						{item.isAnonymous && (
							<Badge variant="outline" className="ml-1">
								{m.common_anonymous()}
							</Badge>
						)}
					</>
				) : (
					<>
						<span>•</span>
						<span>
							{renderRichMessage(
								m.submissions_posting_as({
									name: item.isAnonymous
										? m.common_anonymous()
										: (item.submittedBy?.name ?? m.common_you()),
								}),
								{
									author: (children) => (
										<span className="text-foreground">{children}</span>
									),
								},
							)}
						</span>
					</>
				)}
				{item.genre && (
					<>
						<span>•</span>
						<span>{m.common_genre_value({ genre: item.genre })}</span>
					</>
				)}
			</div>

			<ReleaseDownloadLinks links={item.downloadLinks} />

			{item.uploadRequest && (
				<div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
					<span className="iconify size-3 lucide--git-pull-request" aria-hidden="true" />
					<span>{m.submissions_fulfilling_request()}</span>
					<Link
						to="/requests"
						search={{
							searchType: "all",
							status: "all",
							format: "all",
							requestId: item.uploadRequest.id,
						}}
						className="font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:text-primary"
					>
						{item.uploadRequest.artist
							? `${item.uploadRequest.artist} - ${item.uploadRequest.title}`
							: item.uploadRequest.title}
					</Link>
				</div>
			)}

			{item.notes && (
				<p className="border-t border-border/60 py-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}

			<InfoLinksRow links={item.infoLinks} />

			{item.status !== "pending" && (
				<div className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
					<div>
						{item.status === "approved"
							? item.reviewedBy && reviewed?.label
								? renderRichMessage(
										m.submissions_approved_by_on({
											name: item.reviewedBy.name,
											date: reviewed.label,
										}),
										{
											date: (children) => (
												<time dateTime={reviewed.iso}>{children}</time>
											),
										},
									)
								: item.reviewedBy
									? m.submissions_approved_by({ name: item.reviewedBy.name })
									: reviewed?.label
										? renderRichMessage(
												m.submissions_approved_on({ date: reviewed.label }),
												{
													date: (children) => (
														<time dateTime={reviewed.iso}>
															{children}
														</time>
													),
												},
											)
										: m.submissions_approved_plain()
							: item.reviewedBy && reviewed?.label
								? renderRichMessage(
										m.submissions_rejected_by_on({
											name: item.reviewedBy.name,
											date: reviewed.label,
										}),
										{
											date: (children) => (
												<time dateTime={reviewed.iso}>{children}</time>
											),
										},
									)
								: item.reviewedBy
									? m.submissions_rejected_by({ name: item.reviewedBy.name })
									: reviewed?.label
										? renderRichMessage(
												m.submissions_rejected_on({ date: reviewed.label }),
												{
													date: (children) => (
														<time dateTime={reviewed.iso}>
															{children}
														</time>
													),
												},
											)
										: m.submissions_rejected_plain()}
					</div>
					{item.reviewNote && (
						<p className="rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 whitespace-pre-line text-foreground">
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
