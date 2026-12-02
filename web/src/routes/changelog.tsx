import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { LucideGitBranch, LucideSearch } from "lucide-react";
import { type ChangeEvent, type SubmitEvent, Suspense, useEffect, useRef } from "react";

import { getSession } from "@/auth/func";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/input-group";
import { Kbd } from "@/components/kbd";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { SiteNav } from "@/components/site-nav";

import {
	changeLogInfiniteQueryOptions,
	fetchChangeLogInput,
	type FetchChangeLogShape,
} from "@/queries/change-log";
import { channelMetaQueryOptions } from "@/queries/meta";

import {
	CHANGE_LOG_ACTION_ITEMS,
	CHANGE_LOG_SEARCH_TYPE_ITEMS,
	getChangeLogActionLabel,
	getServerMetaLabel,
} from "@/utils/grammar";
import { renderTextWithLinks } from "@/utils/links";

import type {
	ChangeLogAction,
	ChangeLogActionFilter,
	ChangeLogSearchType,
} from "@/types/change-log";

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

function formatPostedDate(value: Date | string): { iso: string; label: string } {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		return { iso: "", label: "" };
	}
	return {
		iso: date.toISOString(),
		label: DATE_FORMATTER.format(date),
	};
}

export const Route = createFileRoute("/changelog")({
	head: () => ({
		meta: [{ title: "Changelog — Doujin Cafe Indexer" }],
	}),
	validateSearch: fetchChangeLogInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		action: search.action,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(channelMetaQueryOptions("last_change_log_indexed")).catch(noop);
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
	beforeLoad: async () => {
		const session = await getSession();
		if (!session) throw redirect({ to: "/auth/login" });

		return { user: session.user, isAdmin: session.isAdmin };
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();

	return (
		<main className="mx-auto max-w-4xl px-2">
			<a
				href="#results"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring"
			>
				Skip to results
			</a>
			<SiteNav
				current="changelog"
				isAdmin={isAdmin}
				title={
					<>
						Doujin Cafe - <code className="rounded bg-accent p-0.5">#change-log</code>{" "}
						index
					</>
				}
			/>

			<Form />

			<Suspense fallback={<span>Loading...</span>}>
				<Results />
			</Suspense>

			<footer className="mt-8 flex justify-end border-t border-border py-4 text-sm">
				<FooterInfo />

				<div className="flex-1" />
				<a
					href={import.meta.env.VITE_SOURCE_URL}
					target="_blank"
					rel="noopener noreferrer"
					aria-label="Source"
				>
					<LucideGitBranch className="size-4" />
				</a>
			</footer>
		</main>
	);
}

function FooterInfo() {
	const { data } = useSuspenseQuery(channelMetaQueryOptions("last_change_log_indexed"));

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">Metadata</h2>
			{data.map(({ key, value }) => (
				<span key={key} className="text-xs text-muted-foreground">
					{getServerMetaLabel(key)}: {value}
				</span>
			))}
		</section>
	);
}

function Form() {
	const router = useRouter();
	const { search, searchType, action } = Route.useSearch({
		select: ({ search, searchType, action }) => ({
			search,
			searchType,
			action,
		}),
	});

	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.key === "k" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				inputRef.current?.focus();
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, []);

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
		<search className="sticky top-18 z-50 bg-background">
			<form
				onSubmit={handleSubmit}
				className="grid h-18 grid-cols-[1fr_8.5rem] items-center gap-x-2 sm:h-10 sm:grid-cols-[7rem_1fr_8.5rem]"
			>
				<Select<ChangeLogSearchType>
					name="searchType"
					items={CHANGE_LOG_SEARCH_TYPE_ITEMS}
					value={searchType}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, value, action);
					}}
				>
					<SelectTrigger className="w-full" aria-label="Search type">
						<SelectValue placeholder="Query" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{CHANGE_LOG_SEARCH_TYPE_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

				<label htmlFor="changelog-search-input" className="sr-only">
					Search changelog entries
				</label>
				<InputGroup className="order-3 col-span-full sm:order-2 sm:col-span-1">
					<InputGroupInput
						id="changelog-search-input"
						ref={inputRef}
						type="search"
						name="search"
						placeholder="Search changelog..."
						defaultValue={search}
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						enterKeyHint="search"
						onChange={(e: ChangeEvent<HTMLInputElement>) => {
							queueSearchPreload.maybeExecute(e.target.value);
						}}
						className="appearance-none"
					/>
					<InputGroupAddon align="inline-start">
						<LucideSearch aria-hidden="true" />
					</InputGroupAddon>
					<InputGroupAddon align="inline-end" className="hidden sm:flex">
						<Kbd>ctrl</Kbd>
						<Kbd>k</Kbd>
					</InputGroupAddon>
				</InputGroup>

				<Select<ChangeLogActionFilter>
					name="action"
					items={CHANGE_LOG_ACTION_ITEMS}
					value={action}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, searchType, value);
					}}
				>
					<SelectTrigger className="order-2 w-full sm:order-3" aria-label="Action filter">
						<SelectValue placeholder="Action" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{CHANGE_LOG_ACTION_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function Results() {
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
		<section id="results" tabIndex={-1} className="mt-2 flex flex-col gap-2">
			{entries.length > 0 && (
				<ul>
					{entries.map((item, index) => (
						<ChangeLogCard key={item.id} item={item} deferred={index >= 6} />
					))}
				</ul>
			)}

			<section className="mt-2 flex justify-center">
				{hasNextPage ? (
					<Button
						type="button"
						variant="outline"
						size="lg"
						onClick={() => fetchNextPage()}
						disabled={isFetchingNextPage}
					>
						{isFetchingNextPage ? "Loading..." : "Show more"}
					</Button>
				) : (
					<span className="text-sm text-muted-foreground">
						{entries.length === 0 ? "No changelog entries found" : "No more results"}
					</span>
				)}
			</section>
		</section>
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
}: {
	item: FetchChangeLogShape["entries"][number];
	deferred?: boolean;
}) {
	const posted = formatPostedDate(item.postedAt);

	return (
		<li
			className={
				deferred
					? "circle-item-deferred flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
					: "flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
			}
		>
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
					{item.collectionLink && (
						<Button
							type="button"
							size="sm"
							variant="link"
							nativeButton={false}
							render={
								<a
									href={item.collectionLink}
									target="_blank"
									rel="noopener noreferrer"
								/>
							}
						>
							#collections
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						variant="link"
						nativeButton={false}
						render={
							<a href={item.discordLink} target="_blank" rel="noopener noreferrer" />
						}
					>
						Discord
					</Button>
				</div>
			</div>

			{item.releases.length > 0 && (
				<ul className="space-y-1 pl-2 text-xs text-muted-foreground sm:space-y-0.5 sm:text-sm">
					{item.releases.map((rel, idx) => (
						<li key={`${item.id}-${idx}`} className="font-mono">
							{rel}
						</li>
					))}
				</ul>
			)}

			{item.previousFormat && (
				<p className="mt-1.5 text-xs text-muted-foreground">
					prev: <span className="font-mono">{item.previousFormat}</span>
				</p>
			)}

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderTextWithLinks(item.notes)}
				</p>
			)}
		</li>
	);
}
