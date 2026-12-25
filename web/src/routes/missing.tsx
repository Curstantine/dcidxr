import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { lazy, Suspense, useState } from "react";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem, ResultsFallback } from "@/components/results-list";
import { ActiveFilterBanner, AdminCardActions, SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { SortSelect } from "@/components/sort-select";

import { MISSING_META_KEYS, serverMetaQueryOptions } from "@/queries/meta";
import {
	type FetchMissingShape,
	missingInfiniteQueryOptions,
	missingRouteSearchInput,
} from "@/queries/missing";
import { resolveEffectiveSort } from "@/queries/search-helpers";

import { copyToClipboard } from "@/utils/clipboard";
import { getMissingFormatItems, getSearchTypeItems } from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type { MissingFormat, MissingFormatFilter, MissingSearchType } from "@/types/missing";

import { useSearchNavigation } from "@/hooks/use-search-navigation";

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
		meta: [{ title: m.meta_title_missing() }],
	}),
	validateSearch: missingRouteSearchInput,
	loaderDeps: ({ search }) => search,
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
					sort: deps.sort,
				}),
			)
			.catch(noop);
	},
	beforeLoad: requireCollectionsAccess,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections } = Route.useRouteContext();
	const search = Route.useSearch();
	const [createOpen, setCreateOpen] = useState(false);
	const [editId, setEditId] = useState<number | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<{ id: number; circleName: string } | null>(
		null,
	);

	return (
		<PageShell
			current="missing"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			title={m.missing_title()}
			footer={<ServerMetaFooter keys={MISSING_META_KEYS} />}
		>
			<Form isAdmin={isAdmin} onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<ResultsFallback />}>
				<Results
					// Reset expansion state whenever the route search or filters change.
					key={JSON.stringify(search)}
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
	const { search, searchType, format, messageId, circleId, sort } = Route.useSearch();

	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/missing",
		debouncerKey: "HandleMissingSearchChange",
		currentSearch: { search, searchType, format, messageId, circleId, sort },
	});

	return (
		<>
			<SearchBar
				onSubmit={handleSubmit}
				className={cn(
					"items-center gap-1",
					isAdmin
						? "grid-cols-[7rem_1fr_1fr_auto] md:grid-cols-[7rem_1fr_7rem_9.5rem_auto]"
						: "grid-cols-[7rem_1fr_1fr] md:grid-cols-[7rem_1fr_7rem_9.5rem]",
				)}
			>
				<FilterSelect<MissingSearchType>
					name="searchType"
					items={getSearchTypeItems()}
					value={searchType}
					ariaLabel={m.common_search_type()}
					placeholder={m.common_query()}
					onValueChange={(value) => navigateWithSearch({ searchType: value })}
				/>

				<SearchInput
					id="missing-search-input"
					label={m.missing_search_label()}
					inputRef={inputRef}
					placeholder={m.missing_search_placeholder()}
					defaultValue={search}
					className={cn(
						"order-998 md:col-span-1 md:order-[unset]",
						isAdmin ? "col-span-3" : "col-span-full",
					)}
					onChange={(value) => queueSearchPreload.maybeExecute(value)}
				/>

				<FilterSelect<MissingFormatFilter>
					name="format"
					items={getMissingFormatItems()}
					value={format}
					ariaLabel={m.missing_format_aria()}
					placeholder={m.common_format()}
					onValueChange={(value) => navigateWithSearch({ format: value })}
				/>

				<SortSelect
					value={effectiveSort}
					showRelevance={hasSearch}
					onValueChange={(value) => navigateWithSearch({ sort: value })}
					triggerClassName={isAdmin ? "col-span-2 md:col-span-1" : undefined}
				/>

				{isAdmin && (
					<Button
						type="button"
						size="icon"
						aria-label={m.missing_add_discography()}
						title={m.missing_add_discography()}
						className="order-last"
						onClick={onOpenCreate}
					>
						<span className="iconify lucide--plus" aria-hidden="true" />
					</Button>
				)}
			</SearchBar>

			{(messageId || circleId !== undefined) && (
				<ActiveFilterBanner
					message={
						messageId
							? m.missing_filtered_message({ id: messageId })
							: m.collections_filtered_circle({ id: circleId ?? "" })
					}
					clearTo="/missing"
					clearSearch={{
						search,
						searchType,
						format,
						messageId: undefined,
						circleId: undefined,
						sort,
					}}
					clearLabel={m.common_clear_filter()}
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
	const { search, searchType, format, messageId, circleId, sort } = Route.useSearch();
	// Default collapsed: plain listings; Default expanded: filtered or searched listings.
	const shouldExpandByDefault = Boolean(
		search?.trim() || format !== "all" || messageId || circleId !== undefined,
	);
	const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
	const [collapsedIds, setCollapsedIds] = useState<Set<number>>(new Set());

	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		missingInfiniteQueryOptions({ search, searchType, format, messageId, circleId, sort }),
	);

	const discographies = data.pages.flatMap((p) => p.discographies);

	return (
		<InfiniteResultsSection
			isEmpty={discographies.length === 0}
			emptyMessage={m.missing_empty()}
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
					expanded={
						shouldExpandByDefault
							? !collapsedIds.has(item.id)
							: expandedIds.has(item.id)
					}
					onToggle={() => {
						if (shouldExpandByDefault) {
							setCollapsedIds((current) => {
								const next = new Set(current);
								if (next.has(item.id)) {
									next.delete(item.id);
								} else {
									next.add(item.id);
								}
								return next;
							});
							return;
						}
						setExpandedIds((current) => {
							const next = new Set(current);
							if (next.has(item.id)) {
								next.delete(item.id);
							} else {
								next.add(item.id);
							}
							return next;
						});
					}}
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
	expanded,
	onToggle,
	onEdit,
	onDelete,
}: {
	item: FetchMissingShape["discographies"][number];
	deferred?: boolean;
	isAdmin: boolean;
	expanded: boolean;
	onToggle: () => void;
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
		void copyToClipboard(lines.join("\n"), m.common_copied_missing_list());
	};

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">
						{sections.length > 0 || item.notes ? (
							<button
								type="button"
								aria-expanded={expanded}
								className="inline-flex min-h-6 items-center gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
								onClick={onToggle}
							>
								<span>{item.circleName}</span>
								<span
									className={cn(
										"iconify size-4 shrink-0 lucide--chevron-right",
										expanded && "rotate-90",
									)}
									aria-hidden="true"
								/>
							</button>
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
					{item.circleId !== null && (
						<Button
							size="sm"
							variant="link"
							nativeButton={false}
							render={<Link to="/" search={{ circleId: item.circleId }} />}
						>
							{m.missing_collection_link()}
						</Button>
					)}
					<Button type="button" size="sm" variant="outline" onClick={copyMissingList}>
						<span className="iconify size-3 lucide--copy" aria-hidden="true" />
						{m.common_copy()}
					</Button>
					{isAdmin && (
						<AdminCardActions
							onEdit={onEdit}
							editLabel={m.common_edit_item({ name: item.circleName })}
							onDelete={onDelete}
							deleteLabel={m.common_delete_item({ name: item.circleName })}
						/>
					)}
				</div>
			</div>

			<div hidden={!expanded}>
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
			</div>
		</ResultListItem>
	);
}
