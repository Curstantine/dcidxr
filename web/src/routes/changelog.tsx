import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { LucidePencil, LucidePlus, LucideTrash2 } from "lucide-react";
import { type SubmitEvent, Suspense, useRef, useState } from "react";

import { requireSession } from "@/auth/func";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import {
	ChangeLogFormDialog,
	DeleteChangeLogDialog,
} from "@/components/changelog/changelog-dialogs";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { SearchInput } from "@/components/search-input";

import {
	changeLogInfiniteQueryOptions,
	fetchChangeLogInput,
	type FetchChangeLogShape,
} from "@/queries/change-log";
import { CHANGELOG_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";

import { formatPostedDate } from "@/utils/date";
import {
	CHANGE_LOG_ACTION_ITEMS,
	CHANGE_LOG_SEARCH_TYPE_ITEMS,
	getChangeLogActionLabel,
} from "@/utils/grammar";
import { buildDiscordMessageLink, isDiscordMessageId, renderTextWithLinks } from "@/utils/links";

import type {
	ChangeLogAction,
	ChangeLogActionFilter,
	ChangeLogSearchType,
} from "@/types/change-log";

import { cn } from "@/utils";

export const Route = createFileRoute("/changelog")({
	head: () => ({
		meta: [{ title: "#change-log | Doujin Cafe Indexer" }],
	}),
	validateSearch: fetchChangeLogInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		action: search.action,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(CHANGELOG_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				changeLogInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					action: deps.action,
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
	const [editTarget, setEditTarget] = useState<FetchChangeLogShape["entries"][number] | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<FetchChangeLogShape["entries"][number] | null>(
		null,
	);

	return (
		<PageShell
			current="changelog"
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="rounded bg-accent p-0.5">#change-log</code> index
				</>
			}
			footer={<ServerMetaFooter keys={CHANGELOG_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<span>Loading...</span>}>
				<Results
					isAdmin={isAdmin}
					onEdit={(item) => setEditTarget(item)}
					onDelete={(item) => setDeleteTarget(item)}
				/>
			</Suspense>

			{isAdmin && (
				<>
					<ChangeLogFormDialog
						open={createOpen || editTarget !== null}
						entry={editTarget}
						onClose={() => {
							setCreateOpen(false);
							setEditTarget(null);
						}}
					/>
					<DeleteChangeLogDialog
						entry={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const router = useRouter();
	const { search, searchType, action } = Route.useSearch({
		select: ({ search, searchType, action }) => ({
			search,
			searchType,
			action,
		}),
	});

	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to: "/changelog",
				search: {
					search: searchValue || undefined,
					searchType,
					action,
				},
			}),
		{ wait: 350, key: "HandleChangeLogSearchChange" },
	);

	const handleValueChange = async (
		searchValue: string | undefined,
		currentType: ChangeLogSearchType,
		currentAction: ChangeLogActionFilter,
	) => {
		await queueSearchPreload.flush();
		router.navigate({
			to: "/changelog",
			search: {
				search: searchValue || undefined,
				searchType: currentType,
				action: currentAction,
				cursor: undefined,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, searchType, action);
	};

	return (
		<search className="sticky top-18 z-50 bg-background pt-1">
			<form
				onSubmit={handleSubmit}
				className={cn(
					"grid items-center gap-1",
					isAdmin
						? "grid-cols-[1fr_1fr_auto] sm:grid-cols-[7rem_1fr_7rem_auto]"
						: "grid-cols-2 sm:grid-cols-[7rem_1fr_7rem]",
				)}
			>
				<FilterSelect<ChangeLogSearchType>
					name="searchType"
					items={CHANGE_LOG_SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					triggerClassName="order-1"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, value, action);
					}}
				/>

				<SearchInput
					id="changelog-search-input"
					label="Search changelog entries"
					inputRef={inputRef}
					placeholder="Search changelog..."
					defaultValue={search}
					className="order-last col-span-full sm:order-2 sm:col-span-1"
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<ChangeLogActionFilter>
					name="action"
					items={CHANGE_LOG_ACTION_ITEMS}
					value={action}
					ariaLabel="Action filter"
					placeholder="Action"
					triggerClassName="order-2 sm:order-3"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, searchType, value);
					}}
				/>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label="Add changelog entry"
						title="Add changelog entry"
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
		</search>
	);
}

function Results({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (item: FetchChangeLogShape["entries"][number]) => void;
	onDelete: (item: FetchChangeLogShape["entries"][number]) => void;
}) {
	const { search, searchType, action } = Route.useSearch({
		select: ({ search, searchType, action }) => ({
			search,
			searchType,
			action,
		}),
	});

	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		changeLogInfiniteQueryOptions({ search, searchType, action }),
	);

	const entries = data.pages.flatMap((p) => p.entries);

	return (
		<InfiniteResultsSection
			isEmpty={entries.length === 0}
			emptyMessage="No changelog entries found"
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{entries.map((item, index) => (
				<ChangeLogCard
					key={item.id}
					item={item}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onEdit={() => onEdit(item)}
					onDelete={() => onDelete(item)}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function getActionBadgeVariant(action: ChangeLogAction): "secondary" | "destructive" | "outline" {
	switch (action) {
		case "added":
			return "secondary";
		case "removed":
			return "destructive";
		default:
			return "outline";
	}
}

function ChangeLogCard({
	item,
	deferred,
	isAdmin,
	onEdit,
	onDelete,
}: {
	item: FetchChangeLogShape["entries"][number];
	deferred?: boolean;
	isAdmin: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const posted = formatPostedDate(item.postedAt);

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-1.5">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
					<Badge variant={getActionBadgeVariant(item.action)} className="cursor-default">
						{getChangeLogActionLabel(item.action)}
					</Badge>

					{item.circleName && (
						<h2 className="font-medium">
							{item.circle ? (
								<Link
									to="/"
									search={{ search: item.circle.name, searchType: "circle" }}
									className="underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground"
								>
									{item.circleName}
								</Link>
							) : (
								item.circleName
							)}
						</h2>
					)}

					{posted.label && (
						<time dateTime={posted.iso} className="text-xs text-muted-foreground">
							{posted.label}
						</time>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-1.5">
					{isDiscordMessageId(item.collectionMessageId) && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={
								<a
									href={buildDiscordMessageLink(
										"collections",
										item.collectionMessageId,
									)}
									target="_blank"
									rel="noopener noreferrer"
								/>
							}
						>
							#collections
						</Button>
					)}
					{isDiscordMessageId(item.messageId) && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={
								<a
									href={buildDiscordMessageLink("changelog", item.messageId)}
									target="_blank"
									rel="noopener noreferrer"
								/>
							}
						>
							Discord
						</Button>
					)}
					{isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={`Edit changelog entry ${item.id}`}
								title="Edit changelog entry"
								onClick={onEdit}
							>
								<LucidePencil aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={`Delete changelog entry ${item.id}`}
								title="Delete changelog entry"
								onClick={onDelete}
							>
								<LucideTrash2 aria-hidden="true" />
							</Button>
						</>
					)}
				</div>
			</div>

			{item.releases.length > 0 && (
				<ul className="space-y-1 pl-2 text-xs text-muted-foreground sm:space-y-0.5 sm:text-sm">
					{item.releases.map((rel, idx) => (
						<li key={`${item.id}-${idx}`}>{rel}</li>
					))}
				</ul>
			)}

			{item.previousFormat && (
				<p className="mt-1.5 text-xs text-muted-foreground">prev: {item.previousFormat}</p>
			)}

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}
		</ResultListItem>
	);
}
