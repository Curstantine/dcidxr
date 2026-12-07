import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { LucideImages, LucidePlus } from "lucide-react";
import { lazy, Suspense, useCallback, useState } from "react";

import { requireSession, sessionQueryOptions } from "@/auth/func";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { InfiniteResultsSection } from "@/components/results-list";
import { SearchBar } from "@/components/search-bar";
import { SubmissionCard } from "@/components/submissions/submission-card";
import { Toggle } from "@/components/toggle";

import {
	MAX_PENDING_SUBMISSIONS_PER_USER,
	type SubmissionItem,
	submissionSearchInput,
	submissionsInfiniteQueryOptions,
} from "@/queries/submissions";

import { SHARE_CHANNEL_FILTER_ITEMS, SUBMISSION_STATUS_ITEMS } from "@/utils/grammar";

import type { SubmissionChannelFilter, SubmissionStatusFilter } from "@/types/submissions";

import { useShowCovers } from "@/hooks/use-show-covers";
import { cn } from "@/utils";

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
const ReviewApproveSubmissionDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.ReviewApproveSubmissionDialog,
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
		meta: [{ title: "Submissions | Doujin Cafe Indexer" }],
	}),
	validateSearch: submissionSearchInput,
	loaderDeps: ({ search }) => ({
		status: search.status,
		channel: search.channel,
	}),
	loader: async ({ context, deps }) => {
		const session = await context.queryClient
			.ensureQueryData(sessionQueryOptions())
			.catch(() => null);
		const effectiveStatus: SubmissionStatusFilter =
			deps.status ?? (session?.isAdmin ? "pending" : "all");
		return context.queryClient
			.infiniteQuery(
				submissionsInfiniteQueryOptions({
					status: effectiveStatus,
					channel: deps.channel,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, user } = Route.useRouteContext();
	const { status, channel } = Route.useSearch({
		select: ({ status, channel }) => ({ status, channel }),
	});
	const effectiveStatus: SubmissionStatusFilter = status ?? (isAdmin ? "pending" : "all");

	const [showCovers, setShowCovers] = useShowCovers();
	const [createOpen, setCreateOpen] = useState(false);
	const [editPendingTarget, setEditPendingTarget] = useState<SubmissionItem | null>(null);
	const [withdrawTarget, setWithdrawTarget] = useState<SubmissionItem | null>(null);
	const [quickApproveTarget, setQuickApproveTarget] = useState<SubmissionItem | null>(null);
	const [reviewTarget, setReviewTarget] = useState<SubmissionItem | null>(null);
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
			title="Doujin Cafe - Submissions"
			skipTo="#submissions"
			skipLabel="Skip to submissions"
			footer={
				<Suspense fallback={null}>
					<SubmissionsFooterSummary
						isAdmin={isAdmin}
						status={effectiveStatus}
						channel={channel}
					/>
				</Suspense>
			}
		>
			<Suspense
				fallback={
					<div
						role="status"
						aria-live="polite"
						className="py-8 text-center text-sm text-muted-foreground"
					>
						Loading...
					</div>
				}
			>
				<SubmissionsContent
					isAdmin={isAdmin}
					status={effectiveStatus}
					channel={channel}
					showCovers={showCovers}
					onShowCoversChange={setShowCovers}
					onOpenCreate={() => setCreateOpen(true)}
					onEditPending={setEditPendingTarget}
					onWithdrawPending={setWithdrawTarget}
					onQuickApprove={setQuickApproveTarget}
					onEditAndApprove={setReviewTarget}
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

			{!isAdmin && (createOpen || editPendingTarget !== null) && (
				<Suspense fallback={null}>
					<SubmitReleaseDialog
						open
						item={editPendingTarget}
						userName={user.name}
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

			{isAdmin && reviewTarget !== null && (
				<Suspense fallback={null}>
					<ReviewApproveSubmissionDialog
						item={reviewTarget}
						onClose={() => setReviewTarget(null)}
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
}: {
	isAdmin: boolean;
	status: SubmissionStatusFilter;
	channel: SubmissionChannelFilter;
}) {
	const { data } = useSuspenseInfiniteQuery(submissionsInfiniteQueryOptions({ status, channel }));
	const summary = data.pages[0]?.summary ?? { pending: 0, approved: 0, rejected: 0 };

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">Summary</h2>
			<span className="text-xs text-muted-foreground">Pending: {summary.pending}</span>
			<span className="text-xs text-muted-foreground">Approved: {summary.approved}</span>
			<span className="text-xs text-muted-foreground">Rejected: {summary.rejected}</span>
			{!isAdmin && (
				<span className="text-xs text-muted-foreground">
					Pending limit: {summary.pending}/{MAX_PENDING_SUBMISSIONS_PER_USER}
				</span>
			)}
		</section>
	);
}

function SubmissionsContent({
	isAdmin,
	status,
	channel,
	showCovers,
	onShowCoversChange,
	onOpenCreate,
	onEditPending,
	onWithdrawPending,
	onQuickApprove,
	onEditAndApprove,
	onReject,
	onOpenLightbox,
}: {
	isAdmin: boolean;
	status: SubmissionStatusFilter;
	channel: SubmissionChannelFilter;
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
	onOpenCreate: () => void;
	onEditPending: (item: SubmissionItem) => void;
	onWithdrawPending: (item: SubmissionItem) => void;
	onQuickApprove: (item: SubmissionItem) => void;
	onEditAndApprove: (item: SubmissionItem) => void;
	onReject: (item: SubmissionItem) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const navigate = useNavigate({ from: "/submissions" });
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		submissionsInfiniteQueryOptions({ status, channel }),
	);

	const submissions = data.pages.flatMap((p) => p.submissions);
	const pendingCount = data.pages[0]?.summary.pending ?? 0;
	const atPendingLimit = !isAdmin && pendingCount >= MAX_PENDING_SUBMISSIONS_PER_USER;

	return (
		<>
			<SearchBar
				onSubmit={(e) => e.preventDefault()}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-2 sm:grid-cols-[10rem_9rem_auto_1fr]"
						: "grid-cols-2 sm:grid-cols-[10rem_9rem_auto_1fr_auto]",
				)}
			>
				<FilterSelect<SubmissionChannelFilter>
					name="channel"
					items={SHARE_CHANNEL_FILTER_ITEMS}
					value={channel}
					ariaLabel="Filter by channel"
					placeholder="Channel"
					onValueChange={(value) => {
						void navigate({
							search: {
								status,
								channel: value,
							},
						});
					}}
				/>

				<FilterSelect<SubmissionStatusFilter>
					name="status"
					items={SUBMISSION_STATUS_ITEMS}
					value={status}
					ariaLabel="Filter by status"
					placeholder="Status"
					onValueChange={(value) => {
						void navigate({
							search: {
								status: value,
								channel,
							},
						});
					}}
				/>

				<Toggle
					variant="outline"
					title="Show covers"
					pressed={showCovers}
					className="col-span-full sm:col-span-1"
					onPressedChange={onShowCoversChange}
				>
					<LucideImages aria-hidden="true" />
					Show covers
				</Toggle>

				<div className="hidden sm:block" />

				{!isAdmin && (
					<Button
						type="button"
						size="default"
						disabled={atPendingLimit}
						title={
							atPendingLimit
								? `Pending limit reached (${MAX_PENDING_SUBMISSIONS_PER_USER}/${MAX_PENDING_SUBMISSIONS_PER_USER})`
								: "Submit release for approval"
						}
						className="col-span-full sm:col-span-1"
						onClick={onOpenCreate}
					>
						<LucidePlus className="size-3.5" aria-hidden="true" />
						{atPendingLimit
							? `Limit reached (${pendingCount}/${MAX_PENDING_SUBMISSIONS_PER_USER})`
							: "Submit release"}
					</Button>
				)}
			</SearchBar>

			<InfiniteResultsSection
				id="submissions"
				isEmpty={submissions.length === 0}
				emptyMessage={
					isAdmin
						? "No submissions match the selected filters"
						: "You haven't submitted any releases yet"
				}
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
						onEditAndApprove={onEditAndApprove}
						onReject={onReject}
						onOpenLightbox={onOpenLightbox}
					/>
				))}
			</InfiniteResultsSection>
		</>
	);
}
