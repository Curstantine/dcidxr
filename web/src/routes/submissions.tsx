import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { requireSession, sessionQueryOptions } from "@/auth/func";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { InfiniteResultsSection } from "@/components/results-list";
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

import { SHARE_CHANNEL_FILTER_ITEMS, SUBMISSION_STATUS_ITEMS } from "@/utils/grammar";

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
		meta: [{ title: "Submissions | Doujin Cafe Indexer" }],
	}),
	validateSearch: submissionSearchInput,
	loaderDeps: ({ search }) => ({
		status: search.status,
		channel: search.channel,
		sort: search.sort,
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
					sort: deps.sort,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, user } = Route.useRouteContext();
	const { status, channel, sort } = Route.useSearch({
		select: ({ status, channel, sort }) => ({ status, channel, sort }),
	});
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
			title="Doujin Cafe - Submissions"
			skipTo="#submissions"
			skipLabel="Skip to submissions"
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
	const pendingCount = data.pages[0]?.summary.pending ?? 0;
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
					items={SHARE_CHANNEL_FILTER_ITEMS}
					value={channel}
					ariaLabel="Filter by channel"
					placeholder="Channel"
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
					items={SUBMISSION_STATUS_ITEMS}
					value={status}
					ariaLabel="Filter by status"
					placeholder="Status"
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
					title="Show covers"
					pressed={showCovers}
					onPressedChange={onShowCoversChange}
				>
					<span className="iconify lucide--images" aria-hidden="true" />
					Show covers
				</Toggle>

				<div className="hidden md:block" />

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
						className="col-span-full md:col-span-1"
						onClick={onOpenCreate}
					>
						<span className="iconify size-3.5 lucide--plus" aria-hidden="true" />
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
						onReject={onReject}
						onOpenLightbox={onOpenLightbox}
					/>
				))}
			</InfiniteResultsSection>
		</>
	);
}
