import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LucideCopy, LucidePlus } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { requireSession } from "@/auth/func";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";

import { MISSING_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import {
	fetchMissingInput,
	type FetchMissingShape,
	missingInfiniteQueryOptions,
} from "@/queries/missing";

import { copyToClipboard } from "@/utils/clipboard";
import { MISSING_FORMAT_ITEMS, SEARCH_TYPE_ITEMS } from "@/utils/grammar";
import { buildDiscordMessageLink, isDiscordMessageId, renderTextWithLinks } from "@/utils/links";

import type { MissingFormat, MissingFormatFilter, MissingSearchType } from "@/types/missing";

import { useSearchNavigation } from "@/hooks/use-search-navigation";
import { cn } from "@/utils";

const MissingFormDialog = lazy(() =>
	import("@/components/missing/missing-dialogs").then((m) => ({
		default: m.MissingFormDialog,
	})),
);
const DeleteMissingDialog = lazy(() =>
	import("@/components/missing/missing-dialogs").then((m) => ({
		default: m.DeleteMissingDialog,
	})),
);

export const Route = createFileRoute("/missing")({
	head: () => ({
		meta: [{ title: "#missing-discog | Doujin Cafe Indexer" }],
	}),
	validateSearch: fetchMissingInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		format: search.format,
		messageId: search.messageId,
		circleId: search.circleId,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(MISSING_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				missingInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					format: deps.format,
					messageId: deps.messageId,
					circleId: deps.circleId,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();
	const [createOpen, setCreateOpen] = useState(false);
	const [editId, setEditId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; circleName: string } | null>(
		null,
	);

	return (
		<PageShell
			current="missing"
			isAdmin={isAdmin}
			title={
				<>
					Doujin Cafe - <code className="rounded bg-accent p-0.5">#missing-discogs</code>{" "}
					index
				</>
			}
			footer={<ServerMetaFooter keys={MISSING_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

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
				<Results
					isAdmin={isAdmin}
					onEdit={(id) => setEditId(id)}
					onDelete={(target) => setDeleteTarget(target)}
				/>
			</Suspense>

			{isAdmin && (createOpen || editId !== null) && (
				<Suspense fallback={null}>
					<MissingFormDialog
						open
						discographyId={editId}
						onClose={() => {
							setCreateOpen(false);
							setEditId(null);
						}}
					/>
				</Suspense>
			)}

			{isAdmin && deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteMissingDialog
						discography={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</Suspense>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const { search, searchType, format, messageId, circleId } = Route.useSearch({
		select: ({ search, searchType, format, messageId, circleId }) => ({
			search,
			searchType,
			format,
			messageId,
			circleId,
		}),
	});

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/missing",
		debouncerKey: "HandleMissingSearchChange",
		buildPreloadSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			format,
			messageId,
			circleId,
		}),
		buildNavigateSearch: (searchValue) => ({
			search: searchValue || undefined,
			searchType,
			format,
			messageId,
			circleId,
			cursor: undefined,
		}),
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-[1fr_1fr_auto] sm:grid-cols-[7rem_1fr_7rem_auto]"
						: "grid-cols-2 sm:grid-cols-[7rem_1fr_7rem]",
				)}
			>
				<FilterSelect<MissingSearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					triggerClassName="order-1"
					onValueChange={(value) => {
						navigateWithSearch(inputRef.current?.value, {
							search: inputRef.current?.value || undefined,
							searchType: value,
							format,
							messageId,
							circleId,
							cursor: undefined,
						});
					}}
				/>

				<SearchInput
					id="missing-search-input"
					label="Search missing discographies"
					inputRef={inputRef}
					placeholder="Search missing releases..."
					defaultValue={search}
					className="order-last col-span-full sm:order-2 sm:col-span-1"
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<MissingFormatFilter>
					name="format"
					items={MISSING_FORMAT_ITEMS}
					value={format}
					ariaLabel="Missing format"
					placeholder="Format"
					triggerClassName="order-2 sm:order-3"
					onValueChange={(value) => {
						navigateWithSearch(inputRef.current?.value, {
							search: inputRef.current?.value || undefined,
							searchType,
							format: value,
							messageId,
							circleId,
							cursor: undefined,
						});
					}}
				/>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label="Add missing discography"
						title="Add missing discography"
						className="order-3 sm:order-4"
						onClick={onOpenCreate}
					>
						<LucidePlus aria-hidden="true" />
					</Button>
				)}
			</SearchBar>

			{(messageId || circleId !== undefined) && (
				<ActiveFilterBanner
					message={
						messageId
							? `Filtered to Discord message ${messageId}`
							: `Filtered to circle ID ${circleId}`
					}
					clearTo="/missing"
					clearSearch={{
						search,
						searchType,
						format,
						messageId: undefined,
						circleId: undefined,
						cursor: undefined,
					}}
					clearLabel="Clear filter"
				/>
			)}
		</>
	);
}

function Results({
	isAdmin,
	onEdit,
	onDelete,
}: {
	isAdmin: boolean;
	onEdit: (id: number) => void;
	onDelete: (target: { id: number; circleName: string }) => void;
}) {
	const { search, searchType, format, messageId, circleId } = Route.useSearch({
		select: ({ search, searchType, format, messageId, circleId }) => ({
			search,
			searchType,
			format,
			messageId,
			circleId,
		}),
	});

	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		missingInfiniteQueryOptions({ search, searchType, format, messageId, circleId }),
	);

	const discographies = data.pages.flatMap((p) => p.discographies);

	return (
		<InfiniteResultsSection
			isEmpty={discographies.length === 0}
			emptyMessage="No missing discographies found"
			hasNextPage={hasNextPage}
			isFetchingNextPage={isFetchingNextPage}
			onFetchNextPage={() => fetchNextPage()}
		>
			{discographies.map((item, index) => (
				<MissingDiscographyCard
					key={item.id}
					item={item}
					deferred={index >= 6}
					isAdmin={isAdmin}
					onEdit={() => onEdit(item.id)}
					onDelete={() => onDelete({ id: item.id, circleName: item.circleName })}
				/>
			))}
		</InfiniteResultsSection>
	);
}

type ReleaseSection = {
	format: MissingFormat;
	formatLabel: string;
	items: FetchMissingShape["discographies"][number]["releases"];
};

function groupReleasesBySection(
	releases: FetchMissingShape["discographies"][number]["releases"],
): ReleaseSection[] {
	const sections: ReleaseSection[] = [];
	const byKey = new Map<string, ReleaseSection>();

	for (const item of releases) {
		const key = `${item.format}::${item.formatLabel}`;
		let section = byKey.get(key);
		if (!section) {
			section = {
				format: item.format,
				formatLabel: item.formatLabel,
				items: [],
			};
			byKey.set(key, section);
			sections.push(section);
		}
		section.items.push(item);
	}

	return sections;
}

function getFormatBadgeVariant(format: MissingFormat): "destructive" | "secondary" | "outline" {
	switch (format) {
		case "any":
			return "destructive";
		case "lossless":
			return "secondary";
		default:
			return "outline";
	}
}

function MissingDiscographyCard({
	item,
	deferred,
	isAdmin,
	onEdit,
	onDelete,
}: {
	item: FetchMissingShape["discographies"][number];
	deferred?: boolean;
	isAdmin: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const sections = groupReleasesBySection(item.releases);

	const copyMissingList = () => {
		const lines: string[] = [item.circleName];
		for (const section of sections) {
			lines.push("", section.formatLabel);
			for (const rel of section.items) {
				lines.push(rel.content);
			}
		}
		if (item.notes) {
			lines.push("", item.notes);
		}
		void copyToClipboard(lines.join("\n"), "Copied missing list to clipboard");
	};

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">
						{item.circle ? (
							<Link
								to="/"
								search={
									item.circle.messageId
										? { messageId: item.circle.messageId }
										: { search: item.circle.name, searchType: "circle" }
								}
								className="underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground"
							>
								{item.circleName}
							</Link>
						) : (
							item.circleName
						)}
					</h2>
					{sections.map((section) => (
						<Badge
							key={`${section.format}::${section.formatLabel}`}
							variant={getFormatBadgeVariant(section.format)}
							className="ml-1 cursor-default"
						>
							{section.formatLabel} ({section.items.length})
						</Badge>
					))}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					<Button type="button" size="sm" variant="outline" onClick={copyMissingList}>
						<LucideCopy className="size-3" aria-hidden="true" />
						Copy
					</Button>
					{isAdmin ? (
						<AdminCardActions
							discordUrl={
								isDiscordMessageId(item.messageId)
									? buildDiscordMessageLink("missing", item.messageId)
									: undefined
							}
							onEdit={onEdit}
							editLabel={`Edit ${item.circleName}`}
							onDelete={onDelete}
							deleteLabel={`Delete ${item.circleName}`}
						/>
					) : (
						isDiscordMessageId(item.messageId) && (
							<Button
								size="sm"
								variant="link"
								nativeButton={false}
								render={
									<a
										href={buildDiscordMessageLink("missing", item.messageId)}
										target="_blank"
										rel="noopener noreferrer"
									/>
								}
							>
								Discord
							</Button>
						)
					)}
				</div>
			</div>

			{sections.length > 0 && (
				<div className="space-y-3">
					{sections.map((section) => (
						<section
							key={`${section.format}::${section.formatLabel}`}
							className="space-y-1"
						>
							<h3 className="text-xs font-medium text-foreground sm:text-sm">
								{section.formatLabel}
							</h3>
							<ul className="space-y-1 pl-2 text-xs text-muted-foreground sm:space-y-0.5 sm:text-sm">
								{section.items.map((release) => (
									<li key={release.id}>{release.content}</li>
								))}
							</ul>
						</section>
					))}
				</div>
			)}

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}
		</ResultListItem>
	);
}
