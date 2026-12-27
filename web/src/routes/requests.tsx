import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useCallback, useState } from "react";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { UploadRequestCard } from "@/components/requests/request-card";
import { InfiniteResultsSection, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { SortSelect } from "@/components/sort-select";
import { Toggle } from "@/components/toggle";

import {
	MAX_OPEN_REQUESTS_PER_USER,
	requestsRouteSearchInput,
	type UploadRequestItem,
	uploadRequestsInfiniteQueryOptions,
} from "@/queries/requests";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import {
	getRequestFormatItems,
	getRequestStatusItems,
	getShareSearchTypeItems,
} from "@/utils/grammar";

import type { RequestFormatFilter, UploadRequestStatusFilter } from "@/types/requests";
import type { ShareSearchType } from "@/types/sharing";
import type { SortOption } from "@/types/sort";

import { useSearchNavigation } from "@/hooks/use-search-navigation";
import { useShowCovers } from "@/hooks/use-show-covers";

const ImageLightbox = lazy(() =>
	import("@/components/image-lightbox").then((m) => ({
		default: m.ImageLightbox,
	})),
);
const UploadRequestFormDialog = lazy(() =>
	import("@/components/requests/request-dialogs").then((m) => ({
		default: m.UploadRequestFormDialog,
	})),
);
const DeleteUploadRequestDialog = lazy(() =>
	import("@/components/requests/request-dialogs").then((m) => ({
		default: m.DeleteUploadRequestDialog,
	})),
);
const SubmitReleaseDialog = lazy(() =>
	import("@/components/submissions/submission-dialogs").then((m) => ({
		default: m.SubmitReleaseDialog,
	})),
);
const SharedReleaseFormDialog = lazy(() =>
	import("@/components/sharing/sharing-dialogs").then((m) => ({
		default: m.SharedReleaseFormDialog,
	})),
);

export const Route = createFileRoute("/requests")({
	head: () => ({
		meta: [{ title: m.meta_title_requests() }],
	}),
	validateSearch: requestsRouteSearchInput,
	loaderDeps: ({ search }) => search,
	loader: async ({ context, deps }) =>
		context.queryClient
			.infiniteQuery(
				uploadRequestsInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					status: deps.status,
					format: deps.format,
					requestId: deps.requestId,
					sort: deps.sort,
				}),
			)
			.catch(noop),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections, user } = Route.useRouteContext();
	const { search, searchType, status, format, requestId, sort } = Route.useSearch();

	const [showCovers, setShowCovers] = useShowCovers();
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<UploadRequestItem | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<UploadRequestItem | null>(null);
	const [fulfillTarget, setFulfillTarget] = useState<UploadRequestItem | null>(null);
	const [lightbox, setLightbox] = useState<{
		title: string;
		images: string[];
		index: number;
	} | null>(null);

	const handleOpenCreate = useCallback(() => setCreateOpen(true), []);
	const handleOpenLightbox = useCallback((images: string[], title: string) => {
		setLightbox({ title, images, index: 0 });
	}, []);

	return (
		<PageShell
			current="requests"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.requests_title()}
			skipTo="#requests"
			skipLabel={m.nav_skip_requests()}
			footer={
				<Suspense fallback={null}>
					<RequestsFooterSummary
						isAdmin={isAdmin}
						search={search}
						searchType={searchType}
						status={status}
						format={format}
						requestId={requestId}
						sort={sort}
					/>
				</Suspense>
			}
		>
			<RequestsForm
				isAdmin={isAdmin}
				search={search}
				searchType={searchType}
				status={status}
				format={format}
				requestId={requestId}
				sort={sort}
				showCovers={showCovers}
				onShowCoversChange={setShowCovers}
				onOpenCreate={handleOpenCreate}
			/>

			<Suspense fallback={<ResultsFallback />}>
				<RequestsResults
					isAdmin={isAdmin}
					search={search}
					searchType={searchType}
					status={status}
					format={format}
					requestId={requestId}
					sort={sort}
					showCovers={showCovers}
					onFulfill={setFulfillTarget}
					onEdit={setEditTarget}
					onDelete={setDeleteTarget}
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

			{(createOpen || editTarget !== null) && (
				<Suspense fallback={null}>
					<UploadRequestFormDialog
						open
						item={editTarget}
						userName={user.name}
						isAdmin={isAdmin}
						onClose={() => {
							setCreateOpen(false);
							setEditTarget(null);
						}}
					/>
				</Suspense>
			)}

			{deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteUploadRequestDialog
						item={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</Suspense>
			)}

			{fulfillTarget !== null && !isAdmin && (
				<Suspense fallback={null}>
					<SubmitReleaseDialog
						open
						initialChannel="upload"
						fulfillingRequest={fulfillTarget}
						userName={user.name}
						onClose={() => setFulfillTarget(null)}
					/>
				</Suspense>
			)}

			{fulfillTarget !== null && isAdmin && (
				<Suspense fallback={null}>
					<SharedReleaseFormDialog
						open
						channel="upload"
						item={null}
						allowChannelSelect
						fulfillingRequest={fulfillTarget}
						onClose={() => setFulfillTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function RequestsFooterSummary({
	isAdmin,
	search,
	searchType,
	status,
	format,
	requestId,
	sort,
}: {
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	status: UploadRequestStatusFilter;
	format: RequestFormatFilter;
	requestId?: number;
	sort?: SortOption;
}) {
	const { data } = useSuspenseInfiniteQuery(
		uploadRequestsInfiniteQueryOptions({ search, searchType, status, format, requestId, sort }),
	);
	const summary = data.pages[0]?.summary ?? { open: 0, fulfilled: 0, userOpen: 0 };

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">{m.common_summary()}</h2>
			<span className="text-xs text-muted-foreground">
				{m.requests_open_count({ count: summary.open })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.requests_fulfilled_count({ count: summary.fulfilled })}
			</span>
			{!isAdmin && (
				<span className="text-xs text-muted-foreground">
					{m.requests_open_limit({
						count: summary.userOpen,
						max: MAX_OPEN_REQUESTS_PER_USER,
					})}
				</span>
			)}
		</section>
	);
}

function RequestsForm({
	isAdmin,
	search,
	searchType,
	status,
	format,
	requestId,
	sort,
	showCovers,
	onShowCoversChange,
	onOpenCreate,
}: {
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	status: UploadRequestStatusFilter;
	format: RequestFormatFilter;
	requestId?: number;
	sort?: SortOption;
	showCovers: boolean;
	onShowCoversChange: (next: boolean) => void;
	onOpenCreate: () => void;
}) {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/requests",
		debouncerKey: "HandleRequestsSearchChange",
		currentSearch: { search, searchType, status, format, requestId, sort },
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"grid items-center gap-1",
					"grid-cols-[7rem_1fr_1fr_auto] sm:grid-cols-[repeat(5,1fr)_auto] lg:grid-cols-[6.5rem_1fr_7rem_7.5rem_9rem_auto_auto]",
				)}
			>
				<FilterSelect<ShareSearchType>
					name="searchType"
					items={getShareSearchTypeItems()}
					value={searchType}
					ariaLabel={m.common_search_type()}
					placeholder={m.common_query()}
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<SearchInput
					id="requests-search-input"
					label={m.common_search()}
					inputRef={inputRef}
					placeholder={m.requests_search_placeholder()}
					defaultValue={search}
					className="order-998 col-span-3 sm:col-span-5 lg:order-[unset] lg:col-span-1"
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<UploadRequestStatusFilter>
					name="status"
					items={getRequestStatusItems()}
					value={status}
					ariaLabel={m.requests_status_aria()}
					placeholder={m.common_status()}
					onValueChange={(value) => navigateWithSearch({ status: value })}
				/>

				<FilterSelect<RequestFormatFilter>
					name="format"
					items={getRequestFormatItems()}
					value={format}
					ariaLabel={m.requests_preferred_format_aria()}
					placeholder={m.common_format()}
					triggerClassName="col-span-2 sm:col-span-1"
					onValueChange={(value) => navigateWithSearch({ format: value })}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={hasSearch}
					triggerClassName="col-span-2 sm:col-span-1"
					onValueChange={(value) => navigateWithSearch({ sort: value })}
				/>

				<Toggle
					variant="outline"
					title={m.common_show_covers()}
					pressed={showCovers}
					className="col-span-2 lg:col-span-1"
					onPressedChange={onShowCoversChange}
				>
					<span className="iconify lucide--images" aria-hidden="true" />
					{m.common_show_covers()}
				</Toggle>

				<Button
					type="button"
					size="icon"
					aria-label={m.requests_create_aria()}
					title={isAdmin ? m.requests_create_title() : m.requests_post_title()}
					className="order-last"
					onClick={onOpenCreate}
				>
					<span className="iconify lucide--plus" aria-hidden="true" />
				</Button>
			</SearchBar>

			{requestId !== undefined && (
				<ActiveFilterBanner
					message={m.requests_showing_linked()}
					clearTo="/requests"
					clearSearch={{
						search,
						searchType,
						status: "open",
						format,
						requestId: undefined,
						sort,
					}}
					clearLabel={m.common_show_all()}
				/>
			)}
		</>
	);
}

function RequestsResults({
	isAdmin,
	search,
	searchType,
	status,
	format,
	requestId,
	sort,
	showCovers,
	onFulfill,
	onEdit,
	onDelete,
	onOpenLightbox,
}: {
	isAdmin: boolean;
	search?: string;
	searchType: ShareSearchType;
	status: UploadRequestStatusFilter;
	format: RequestFormatFilter;
	requestId?: number;
	sort?: SortOption;
	showCovers: boolean;
	onFulfill: (item: UploadRequestItem) => void;
	onEdit: (item: UploadRequestItem) => void;
	onDelete: (item: UploadRequestItem) => void;
	onOpenLightbox: (images: string[], title: string) => void;
}) {
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		uploadRequestsInfiniteQueryOptions({ search, searchType, status, format, requestId, sort }),
	);

	const requests = data.pages.flatMap((p) => p.requests);

	return (
		<InfiniteResultsSection
			id="requests"
			isEmpty={requests.length === 0}
			emptyMessage={m.requests_empty()}
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{requests.map((item, index) => (
				<UploadRequestCard
					key={item.id}
					item={item}
					index={index}
					deferred={index >= 6}
					showCovers={showCovers}
					isAdmin={isAdmin}
					onFulfill={onFulfill}
					onEdit={onEdit}
					onDelete={onDelete}
					onOpenLightbox={onOpenLightbox}
				/>
			))}
		</InfiniteResultsSection>
	);
}
