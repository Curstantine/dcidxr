import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { LucideCopy, LucideMusic2 } from "lucide-react";
import { type SubmitEvent, Suspense, useRef } from "react";

import { requireSession } from "@/auth/func";

import { Button } from "@/components/button";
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
import { parseDiscordMessageLink } from "@/utils/links";

import type { SearchType } from "@/types/circle";

export const Route = createFileRoute("/")({
	validateSearch: fetchCirclesInput,
	head: () => ({
		meta: [{ title: "#collections | Doujin Cafe Indexer" }],
	}),
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		includeTracks: search.includeTracks,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(serverMetaQueryOptions(COLLECTIONS_META_KEYS)).catch(noop);
		return context.queryClient
			.infiniteQuery(
				circlesInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					includeTracks: deps.includeTracks,
				}),
			)
			.catch(noop);
	},
	beforeLoad: () => requireSession(),
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();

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
			<Form />

			<Suspense fallback={<span>Loading...</span>}>
				<Results />
			</Suspense>
		</PageShell>
	);
}

function Form() {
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
		<search className="sticky top-18 z-50 bg-background">
			<form
				onSubmit={handleSubmit}
				className="grid h-18 grid-cols-[1fr_8rem] items-center gap-x-2 sm:h-10 sm:grid-cols-[7rem_1fr_8rem]"
			>
				<FilterSelect<SearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					ariaLabel="Search type"
					placeholder="Query"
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

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function Results() {
	const { search, searchType, includeTracks } = Route.useSearch({
		select: ({ search, searchType, includeTracks }) => ({
			search,
			searchType,
			includeTracks,
		}),
	});
	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		circlesInfiniteQueryOptions({ search, searchType, includeTracks }),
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
					missingLink={circle.missingLink}
					releases={circle.releases}
					deferred={index >= 6}
				/>
			))}
		</InfiniteResultsSection>
	);
}

function CircleLine({
	name,
	status,
	statusText,
	releases,
	megaLinks,
	missingLink,
	deferred,
}: FetchCirclesShape["circles"][number] & { deferred?: boolean }) {
	const parsedMissingLink = missingLink ? parseDiscordMessageLink(missingLink) : null;

	return (
		<ResultListItem deferred={deferred}>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					<h2 className="font-medium">{name}</h2>
					<StatusIndicator status={status} statusText={statusText} />
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{missingLink && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={
								parsedMissingLink?.page === "/missing" ? (
									<Link
										to="/missing"
										search={{ messageId: parsedMissingLink.messageId }}
									/>
								) : (
									<a
										href={missingLink}
										target="_blank"
										rel="noopener noreferrer"
									/>
								)
							}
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
