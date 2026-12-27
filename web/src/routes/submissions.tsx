import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { InfiniteResultsSection, ResultsFallback } from "@/components/results-list";
import { SearchBar } from "@/components/search-bar";
import { SortSelect } from "@/components/sort-select";
import { SubmissionCard } from "@/components/submissions/submission-card";
import { Toggle } from "@/components/toggle";

import {
	MAX_PENDING_SUBMISSIONS_PER_USER,
	type SubmissionItem,
	submissionSearchInput,
	submissionsInfiniteQueryOptions,
} from "@/queries/submissions";

import { getShareChannelFilterItems, getSubmissionStatusItems } from "@/utils/grammar";

import { DEFAULT_SORT, type SortOption } from "@/types/sort";
import type { SubmissionChannelFilter, SubmissionStatusFilter } from "@/types/submissions";

import { useShowCovers } from "@/hooks/use-show-covers";

const ImageLightbox = lazy(() =>
	import("@/components/image-lightbox").then((m) => ({
		default: m.ImageLightbox,
	})),
);
const SubmitReleaseDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.SubmitReleaseDialog,
	})),
);
const QuickApproveSubmissionDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.QuickApproveSubmissionDialog,
	})),
);
const RejectSubmissionDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.RejectSubmissionDialog,
	})),
);
const WithdrawSubmissionDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.WithdrawSubmissionDialog,
	})),
);

export const Route = createFileRoute("/submissions")({
	head: () => ({
		meta: [{ title: m.meta_title_submissions() }],
	}),
	validateSearch: submissionSearchInput,
	loaderDeps: ({ search }) => search,
	loader: async ({ context, deps }) => {
		const effectiveStatus: SubmissionStatusFilter =
			deps.status ?? (context.isAdmin ? "pending" : "all");
		return context.queryClient
			.infiniteQuery(
				submissionsInfiniteQueryOptions({
					status: effectiveStatus,
					channel: deps.channel,
					sort: deps.sort,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections, user } = Route.useRouteContext();
	const { status, channel, sort } = Route.useSearch();
	const effectiveStatus: SubmissionStatusFilter = status ?? (isAdmin ? "pending" : "all");

	const [showCovers, setShowCovers] = useShowCovers();
	const [createOpen, setCreateOpen] = useState(false);
	const [editPendingTarget, setEditPendingTarget] = useState<SubmissionItem | null>(null);
	const [withdrawTarget, setWithdrawTarget] = useState<SubmissionItem | null>(null);
	const [quickApproveTarget, setQuickApproveTarget] = useState<SubmissionItem | null>(null);
	const [rejectTarget, setRejectTarget] = useState<SubmissionItem | null>(null);
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);

	const handleOpenLightbox = useCallback((images: string[], title: string) => {
		setLightbox({ title, images, index: 0 });
	}, []);

	return (
		<PageShell
			current="submissions"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.submissions_title()}
			skipTo="#submissions"
			skipLabel={m.nav_skip_submissions()}
			footer={
				<Suspense fallback={null}>
					<SubmissionsFooterSummary
						isAdmin={isAdmin}
						status={effectiveStatus}
						channel={channel}
						sort={sort}
					/>
				</Suspense>
			}
		>
			<Suspense fallback={<ResultsFallback />}>
				<SubmissionsContent
					isAdmin={isAdmin}
					status={effectiveStatus}
					channel={channel}
					sort={sort}
					showCovers={showCovers}
					onShowCoversChange={setShowCovers}
					onOpenCreate={() => setCreateOpen(true)}
					onEditPending={setEditPendingTarget}
					onWithdrawPending={setWithdrawTarget}
					onQuickApprove={setQuickApproveTarget}
					onReject={setRejectTarget}
					onOpenLightbox={handleOpenLightbox}
				/>
			</Suspense>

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

			{(editPendingTarget !== null || (!isAdmin && createOpen)) && (
				<Suspense fallback={null}>
					<SubmitReleaseDialog
						open
						item={editPendingTarget}
						userName={user.name}
						isAdmin={isAdmin}
						onClose={() => {
							setCreateOpen(false);
							setEditPendingTarget(null);
						}}
					/>
				</Suspense>
			)}

			{!isAdmin && withdrawTarget !== null && (
				<Suspense fallback={null}>
					<WithdrawSubmissionDialog
						item={withdrawTarget}
						onClose={() => setWithdrawTarget(null)}
					/>
				</Suspense>
			)}

			{isAdmin && quickApproveTarget !== null && (
				<Suspense fallback={null}>
					<QuickApproveSubmissionDialog
						item={quickApproveTarget}
						onClose={() => setQuickApproveTarget(null)}
					/>
				</Suspense>
			)}

			{isAdmin && rejectTarget !== null && (
				<Suspense fallback={null}>
					<RejectSubmissionDialog
						item={rejectTarget}
						onClose={() => setRejectTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function SubmissionsFooterSummary({
	isAdmin,
	status,
	channel,
	sort,
}: {
	isAdmin: boolean;
	status: SubmissionStatusFilter;
	channel: SubmissionChannelFilter;
	sort?: SortOption;
}) {
	const { data } = useSuspenseInfiniteQuery(
		submissionsInfiniteQueryOptions({ status, channel, sort }),
	);
	const summary = data.pages[0]?.summary ?? { pending: 0, approved: 0, rejected: 0 };

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">{m.common_summary()}</h2>
			<span className="text-xs text-muted-foreground">
				{m.submissions_pending_count({ count: summary.pending })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.submissions_approved_count({ count: summary.approved })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.submissions_rejected_count({ count: summary.rejected })}
			</span>
			{!isAdmin && (
				<span className="text-xs text-muted-foreground">
					{m.submissions_pending_limit({
						count: summary.pending,
						max: MAX_PENDING_SUBMISSIONS_PER_USER,
					})}
				</span>
			)}
		</section>
	);
}

function SubmissionsContent({
	isAdmin,
	status,
	channel,
	sort,
	showCovers,
	onShowCoversChange,
	onOpenCreate,
	onEditPending,
	onWithdrawPending,
	onQuickApprove,
	onReject,
	onOpenLightbox,
}: {
	isAdmin: boolean;
	status: SubmissionStatusFilter;
	channel: SubmissionChannelFilter;
	sort?: SortOption;
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
	onOpenCreate: () => void;
	onEditPending: (item: SubmissionItem) => void;
	onWithdrawPending: (item: SubmissionItem) => void;
	onQuickApprove: (item: SubmissionItem) => void;
	onReject: (item: SubmissionItem) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const navigate = useNavigate({ from: "/submissions" });
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		submissionsInfiniteQueryOptions({ status, channel, sort }),
	);

	const submissions = data.pages.flatMap((p) => p.submissions);
	const pendingCount = data.pages[0]?.summary?.pending ?? 0;
	const atPendingLimit = !isAdmin && pendingCount >= MAX_PENDING_SUBMISSIONS_PER_USER;

	return (
		<>
			<SearchBar
				onSubmit={(e) => e.preventDefault()}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-2 md:grid-cols-[9.5rem_8.5rem_9.5rem_auto_1fr]"
						: "grid-cols-2 md:grid-cols-[9.5rem_8.5rem_9.5rem_auto_1fr_auto]",
				)}
			>
				<FilterSelect<SubmissionChannelFilter>
					name="channel"
					items={getShareChannelFilterItems()}
					value={channel}
					ariaLabel={m.submissions_filter_channel_aria()}
					placeholder={m.common_channel()}
					onValueChange={(value) => {
						void navigate({
							search: {
								status,
								channel: value,
								sort,
							},
						});
					}}
				/>

				<FilterSelect<SubmissionStatusFilter>
					name="status"
					items={getSubmissionStatusItems()}
					value={status}
					ariaLabel={m.submissions_filter_status_aria()}
					placeholder={m.common_status()}
					onValueChange={(value) => {
						void navigate({
							search: {
								status: value,
								channel,
								sort,
							},
						});
					}}
				/>

				<SortSelect
					value={sort ?? DEFAULT_SORT}
					showRelevance={false}
					onValueChange={(value) => {
						void navigate({
							search: {
								status,
								channel,
								sort: value,
							},
						});
					}}
				/>

				<Toggle
					variant="outline"
					title={m.common_show_covers()}
					pressed={showCovers}
					onPressedChange={onShowCoversChange}
				>
					<span className="iconify lucide--images" aria-hidden="true" />
					{m.common_show_covers()}
				</Toggle>

				<div className="hidden md:block" />

				{!isAdmin && (
					<Button
						type="button"
						size="default"
						disabled={atPendingLimit}
						title={
							atPendingLimit
								? m.submissions_pending_limit_reached({
										count: MAX_PENDING_SUBMISSIONS_PER_USER,
										max: MAX_PENDING_SUBMISSIONS_PER_USER,
									})
								: m.sharing_submit_for_approval()
						}
						className="col-span-full md:col-span-1"
						onClick={onOpenCreate}
					>
						<span className="iconify size-3.5 lucide--plus" aria-hidden="true" />
						{atPendingLimit
							? m.submissions_limit_reached_short({
									count: pendingCount,
									max: MAX_PENDING_SUBMISSIONS_PER_USER,
								})
							: m.submissions_submit_release()}
					</Button>
				)}
			</SearchBar>

			<InfiniteResultsSection
				id="submissions"
				isEmpty={submissions.length === 0}
				emptyMessage={isAdmin ? m.submissions_empty_admin() : m.submissions_empty_user()}
				hasNextPage={hasNextPage}
				isFetchingNextPage={isFetchingNextPage}
				onFetchNextPage={() => fetchNextPage()}
			>
				{submissions.map((item, index) => (
					<SubmissionCard
						key={item.id}
						item={item}
						index={index}
						deferred={index >= 6}
						showCovers={showCovers}
						isAdmin={isAdmin}
						onEditPending={onEditPending}
						onWithdrawPending={onWithdrawPending}
						onQuickApprove={onQuickApprove}
						onReject={onReject}
						onOpenLightbox={onOpenLightbox}
					/>
				))}
			</InfiniteResultsSection>
		</>
	);
}
