import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { LucideCopy, LucidePencil, LucidePlus, LucideTrash2, LucideX } from "lucide-react";
import { type SubmitEvent, Suspense, useRef, useState } from "react";

import { requireSession } from "@/auth/func";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { DeleteMissingDialog, MissingFormDialog } from "@/components/missing/missing-dialogs";
import { PageShell, ServerMetaFooter } from "@/components/page-shell";
import { InfiniteResultsSection, ResultListItem } from "@/components/results-list";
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

import { cn } from "@/utils";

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
	beforeLoad: () => requireSession(),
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
			<MessageFilterBanner />

			<Suspense fallback={<span>Loading...</span>}>
				<Results
					isAdmin={isAdmin}
					onEdit={(id) => setEditId(id)}
					onDelete={(target) => setDeleteTarget(target)}
				/>
			</Suspense>

			{isAdmin && (
				<>
					<MissingFormDialog
						open={createOpen || editId !== null}
						discographyId={editId}
						onClose={() => {
							setCreateOpen(false);
							setEditId(null);
						}}
					/>
					<DeleteMissingDialog
						discography={deleteTarget}
						onClose={() => setDeleteTarget(null)}
					/>
				</>
			)}
		</PageShell>
	);
}

function Form({ isAdmin, onOpenCreate }: { isAdmin: boolean; onOpenCreate: () => void }) {
	const router = useRouter();
	const { search, searchType, format, messageId, circleId } = Route.useSearch({
		select: ({ search, searchType, format, messageId, circleId }) => ({
			search,
			searchType,
			format,
			messageId,
			circleId,
		}),
	});

	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to: "/missing",
				search: {
					search: searchValue || undefined,
					searchType,
					format,
					messageId,
					circleId,
				},
			}),
		{ wait: 350, key: "HandleMissingSearchChange" },
	);

	const handleValueChange = async (
		searchValue: string | undefined,
		currentType: MissingSearchType,
		currentFormat: MissingFormatFilter,
	) => {
		await queueSearchPreload.flush();
		router.navigate({
			to: "/missing",
			search: {
				search: searchValue || undefined,
				searchType: currentType,
				format: currentFormat,
				messageId,
				circleId,
				cursor: undefined,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, searchType, format);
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
				<FilterSelect<MissingSearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
					triggerClassName="order-1"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, value, format);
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
						handleValueChange(inputRef.current?.value, searchType, value);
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

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function MessageFilterBanner() {
	const router = useRouter();
	const { search, searchType, format, messageId, circleId } = Route.useSearch({
		select: ({ search, searchType, format, messageId, circleId }) => ({
			search,
			searchType,
			format,
			messageId,
			circleId,
		}),
	});

	if (!messageId && circleId === undefined) return null;

	return (
		<div className="mt-1 flex items-center justify-between rounded-md border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
			<span>
				{messageId ? (
					<>
						Filtered to Discord message{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{messageId}
						</code>
					</>
				) : (
					<>
						Filtered to circle ID{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{circleId}
						</code>
					</>
				)}
			</span>
			<Button
				type="button"
				size="xs"
				variant="ghost"
				onClick={() =>
					router.navigate({
						to: "/missing",
						search: {
							search,
							searchType,
							format,
							messageId: undefined,
							circleId: undefined,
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
					{isDiscordMessageId(item.messageId) && (
						<Button
							type="button"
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
					)}
					<Button type="button" size="sm" variant="outline" onClick={copyMissingList}>
						<LucideCopy className="size-3" />
						Copy
					</Button>
					{isAdmin && (
						<>
							<Button
								type="button"
								size="icon-sm"
								variant="outline"
								aria-label={`Edit ${item.circleName}`}
								title="Edit missing entry"
								onClick={onEdit}
							>
								<LucidePencil aria-hidden="true" />
							</Button>
							<Button
								type="button"
								size="icon-sm"
								variant="destructive"
								aria-label={`Delete ${item.circleName}`}
								title="Delete missing entry"
								onClick={onDelete}
							>
								<LucideTrash2 aria-hidden="true" />
							</Button>
						</>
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
