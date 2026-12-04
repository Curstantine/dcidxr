import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import {
	LucideCopy,
	LucideMusic2,
	LucidePencil,
	LucidePlus,
	LucideTrash2,
	LucideX,
} from "lucide-react";
import { type SubmitEvent, Suspense, useRef, useState } from "react";

import { requireSession } from "@/auth/func";

import { Button } from "@/components/button";
import { CircleFormDialog, DeleteCircleDialog } from "@/components/collections/circle-dialogs";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { SearchInput } from "@/components/search-input";
import { StatusIndicator } from "@/components/status-indicator";
import { Toggle } from "@/components/toggle";

import {
	circlesInfiniteQueryOptions,
	type FetchCirclesShape,
	fetchCirclesInput,
} from "@/queries/circle";
import { COLLECTIONS_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";

import { copyToClipboard } from "@/utils/clipboard";
import { SEARCH_TYPE_ITEMS } from "@/utils/grammar";

import type { SearchType } from "@/types/circle";

import { cn } from "@/utils";

export const Route = createFileRoute("/")({
	validateSearch: fetchCirclesInput,
	head: () => ({
		meta: [{ title: "#collections | Doujin Cafe Indexer" }],
	}),
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		includeTracks: search.includeTracks,
		messageId: search.messageId,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(COLLECTIONS_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				circlesInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					includeTracks: deps.includeTracks,
					messageId: deps.messageId,
				}),
			)
			.catch(noop);
	},
	beforeLoad: () => requireSession(),
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();
	const [createOpen, setCreateOpen] = useState(false);
	const [editCircleId, setEditCircleId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

	return (
		<PageShell
			current="index"
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="rounded bg-accent p-0.5">#collections</code>{" "}
					index
				</>
			}
			footer={<ServerMetaFooter keys={COLLECTIONS_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<span>Loading...</span>}>
				<Results
					isAdmin={isAdmin}
					onEdit={(id) => setEditCircleId(id)}
					onDelete={(circle) => setDeleteTarget(circle)}
				/>
			</Suspense>

			{isAdmin && (
				<>
					<CircleFormDialog
						open={createOpen || editCircleId !== null}
						circleId={editCircleId}
						onClose={() => {
							setCreateOpen(false);
							setEditCircleId(null);
						}}
					/>
					<DeleteCircleDialog
						circle={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const router = useRouter();
	const { search, searchType, includeTracks } = Route.useSearch({
		select: ({ search, searchType, includeTracks }) => ({
			search,
			searchType,
			includeTracks,
		}),
	});

	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to: "/",
				search: {
					search: searchValue,
					searchType,
					includeTracks,
				},
			}),
		{ wait: 350, key: "HandleSearchChange" },
	);

	const handleValueChange = async (
		searchValue: string | undefined,
		currentType: SearchType,
		currentIncludeTracks: boolean,
	) => {
		await queueSearchPreload.flush();
		router.navigate({
			to: "/",
			search: {
				search: searchValue || undefined,
				searchType: currentType,
				includeTracks: currentIncludeTracks,
				cursor: undefined,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, searchType, includeTracks);
	};

	return (
		<search className="sticky top-18 z-50 bg-background pt-1">
			<form
				onSubmit={handleSubmit}
				className={cn(
					"grid items-center gap-1",
					isAdmin
						? "grid-cols-[1fr_8rem_auto] sm:grid-cols-[7rem_1fr_8rem_auto]"
						: "grid-cols-[1fr_8rem] sm:grid-cols-[7rem_1fr_8rem]",
				)}
			>
				<FilterSelect<SearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					triggerClassName="order-1"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, value, includeTracks);
					}}
				/>

				<SearchInput
					id="search-input"
					label="Search"
					inputRef={inputRef}
					placeholder="Search..."
					defaultValue={search}
					className="order-last col-span-full sm:order-2 sm:col-span-1"
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<Toggle
					variant="outline"
					title="Include tracks"
					pressed={includeTracks}
					className="order-2 sm:order-3"
					onPressedChange={(p) => {
						handleValueChange(inputRef.current?.value, searchType, p);
					}}
				>
					<LucideMusic2 aria-hidden="true" />
					{includeTracks ? "Include tracks" : "Exclude tracks"}
				</Toggle>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label="Add circle"
						title="Add circle"
						className="order-3 sm:order-4"
						onClick={onOpenCreate}
					>
						<LucidePlus aria-hidden="true" />
					</Button>
				)}

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
			<MessageFilterBanner />
		</search>
	);
}

function MessageFilterBanner() {
	const router = useRouter();
	const { search, searchType, includeTracks, messageId } = Route.useSearch({
		select: ({ search, searchType, includeTracks, messageId }) => ({
			search,
			searchType,
			includeTracks,
			messageId,
		}),
	});

	if (!messageId) return null;

	return (
		<div className="mt-1 flex items-center justify-between rounded-md border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
			<span>
				Filtered to Discord message{" "}
				<code className="rounded bg-accent px-1 py-0.5 text-foreground">{messageId}</code>
			</span>
			<Button
				type="button"
				size="xs"
				variant="ghost"
				onClick={() =>
					router.navigate({
						to: "/",
						search: {
							search,
							searchType,
							includeTracks,
							messageId: undefined,
							cursor: undefined,
						},
					})
				}
			>
				<LucideX className="size-3" aria-hidden="true" />
				Clear filter
			</Button>
		</div>
	);
}

function Results({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (id: number) => void;
	onDelete: (circle: { id: number; name: string }) => void;
}) {
	const { search, searchType, includeTracks, messageId } = Route.useSearch({
		select: ({ search, searchType, includeTracks, messageId }) => ({
			search,
			searchType,
			includeTracks,
			messageId,
		}),
	});
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		circlesInfiniteQueryOptions({ search, searchType, includeTracks, messageId }),
	);

	const circles = data.pages.flatMap((p) => p.circles);

	return (
		<InfiniteResultsSection
			isEmpty={circles.length === 0}
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{circles.map((circle, index) => (
				<CircleLine
					key={circle.id}
					id={circle.id}
					name={circle.name}
					status={circle.status}
					statusText={circle.statusText}
					megaLinks={circle.megaLinks}
					messageId={circle.messageId}
					missingDiscographies={circle.missingDiscographies}
					releases={circle.releases}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onEdit={() => onEdit(circle.id)}
					onDelete={() => onDelete({ id: circle.id, name: circle.name })}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function CircleLine({
	id,
	name,
	status,
	statusText,
	releases,
	megaLinks,
	missingDiscographies,
	deferred,
	isAdmin,
	onEdit,
	onDelete,
}: FetchCirclesShape["circles"][number] & {
	deferred?: boolean;
	isAdmin: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">{name}</h2>
					<StatusIndicator status={status} statusText={statusText} />
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{missingDiscographies.length > 0 && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={<Link to="/missing" search={{ circleId: id }} />}
						>
							Missing
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() =>
							void copyToClipboard(
								megaLinks.join("\n"),
								"Copied all links to clipboard",
							)
						}
					>
						<LucideCopy className="size-3" />
						Copy Links
					</Button>
					{isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={`Edit ${name}`}
								title="Edit circle"
								onClick={onEdit}
							>
								<LucidePencil aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={`Delete ${name}`}
								title="Delete circle"
								onClick={onDelete}
							>
								<LucideTrash2 aria-hidden="true" />
							</Button>
						</>
					)}
				</div>
			</div>
			<ul className="space-y-3 text-xs text-muted-foreground sm:space-y-0 sm:text-sm">
				{releases.map((release) => (
					<ReleaseLine key={release.id} release={release} />
				))}
			</ul>
		</ResultListItem>
	);
}

function ReleaseLine({
	release,
}: {
	release: FetchCirclesShape["circles"][number]["releases"][number];
}) {
	const tracks = (release as { tracks?: { id: number; name: string }[] }).tracks;

	return (
		<li className="flex flex-col gap-y-1 py-1">
			<a href={release.megaLink} target="_blank" rel="noopener noreferrer">
				{release.name}
			</a>
			{tracks && tracks.length > 0 && (
				<ul className="space-y-0.5 pl-4">
					{tracks.map((track) => (
						<li key={track.id} className="text-muted-foreground">
							{track.name}
						</li>
					))}
				</ul>
			)}
		</li>
	);
}
