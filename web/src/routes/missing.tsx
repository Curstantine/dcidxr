import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { LucideCopy, LucideGitBranch, LucideSearch, LucideX } from "lucide-react";
import {
	type ChangeEvent,
	type ReactNode,
	Suspense,
	type SubmitEvent,
	useEffect,
	useRef,
} from "react";
import { toast } from "sonner";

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

import { missingMetaQueryOptions } from "@/queries/meta";
import {
	fetchMissingInput,
	type FetchMissingShape,
	missingInfiniteQueryOptions,
} from "@/queries/missing";

import { getServerMetaLabel, MISSING_FORMAT_ITEMS, SEARCH_TYPE_ITEMS } from "@/utils/grammar";

import type { MissingFormat, MissingFormatFilter, MissingSearchType } from "@/types/missing";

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
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(missingMetaQueryOptions).catch(noop);
		return context.queryClient
			.infiniteQuery(
				missingInfiniteQueryOptions({
					search: deps.search,
					searchType: deps.searchType,
					format: deps.format,
					messageId: deps.messageId,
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
				current="missing"
				isAdmin={isAdmin}
				title={
					<>
						Doujin Cafe -{" "}
						<code className="rounded bg-accent p-0.5">#missing-discogs</code> index
					</>
				}
			/>

			<Form />
			<MessageFilterBanner />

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
	const { data } = useSuspenseQuery(missingMetaQueryOptions);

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
	const { search, searchType, format, messageId } = Route.useSearch({
		select: ({ search, searchType, format, messageId }) => ({
			search,
			searchType,
			format,
			messageId,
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
				to: "/missing",
				search: {
					search: searchValue || undefined,
					searchType,
					format,
					messageId,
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
				cursor: undefined,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, searchType, format);
	};

	return (
		<search className="sticky top-18 z-50 bg-background">
			<form
				onSubmit={handleSubmit}
				className="grid h-18 grid-cols-[1fr_8.5rem] items-center gap-x-2 sm:h-10 sm:grid-cols-[7rem_1fr_8.5rem]"
			>
				<Select<MissingSearchType>
					name="searchType"
					items={SEARCH_TYPE_ITEMS}
					value={searchType}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, value, format);
					}}
				>
					<SelectTrigger className="w-full" aria-label="Search type">
						<SelectValue placeholder="Query" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{SEARCH_TYPE_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

				<label htmlFor="missing-search-input" className="sr-only">
					Search missing discographies
				</label>
				<InputGroup className="order-3 col-span-full sm:order-2 sm:col-span-1">
					<InputGroupInput
						id="missing-search-input"
						ref={inputRef}
						type="search"
						name="search"
						placeholder="Search missing releases..."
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

				<Select<MissingFormatFilter>
					name="format"
					items={MISSING_FORMAT_ITEMS}
					value={format}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, searchType, value);
					}}
				>
					<SelectTrigger
						className="order-2 w-full sm:order-3"
						aria-label="Missing format"
					>
						<SelectValue placeholder="Format" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{MISSING_FORMAT_ITEMS.map((item) => (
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

function MessageFilterBanner() {
	const router = useRouter();
	const { search, searchType, format, messageId } = Route.useSearch({
		select: ({ search, searchType, format, messageId }) => ({
			search,
			searchType,
			format,
			messageId,
		}),
	});

	if (!messageId) return null;

	return (
		<div className="mt-2 flex items-center justify-between rounded-md border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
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
						to: "/missing",
						search: {
							search,
							searchType,
							format,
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

function Results() {
	const { search, searchType, format, messageId } = Route.useSearch({
		select: ({ search, searchType, format, messageId }) => ({
			search,
			searchType,
			format,
			messageId,
		}),
	});

	const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
		missingInfiniteQueryOptions({ search, searchType, format, messageId }),
	);

	const discographies = data.pages.flatMap((p) => p.discographies);

	return (
		<section id="results" tabIndex={-1} className="mt-2 flex flex-col gap-2">
			{discographies.length > 0 && (
				<ul>
					{discographies.map((item, index) => (
						<MissingDiscographyCard key={item.id} item={item} deferred={index >= 6} />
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
						{discographies.length === 0
							? "No missing discographies found"
							: "No more results"}
					</span>
				)}
			</section>
		</section>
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

const URL_TOKEN_REGEX = /<?(https?:\/\/[^\s<>]+)>?/g;

function renderNotesWithLinks(notes: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	let lastIndex = 0;
	let key = 0;

	for (const match of notes.matchAll(URL_TOKEN_REGEX)) {
		const matchIndex = match.index ?? 0;
		if (matchIndex > lastIndex) {
			nodes.push(notes.slice(lastIndex, matchIndex));
		}

		const url = match[1];
		nodes.push(
			<a
				key={key}
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				className="underline underline-offset-2 hover:text-foreground"
			>
				{url}
			</a>,
		);
		key += 1;
		lastIndex = matchIndex + match[0].length;
	}

	if (lastIndex < notes.length) {
		nodes.push(notes.slice(lastIndex));
	}

	return nodes;
}

function MissingDiscographyCard({
	item,
	deferred,
}: {
	item: FetchMissingShape["discographies"][number];
	deferred?: boolean;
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
		navigator.clipboard.writeText(lines.join("\n"));
		toast.success("Copied missing list to clipboard");
	};

	return (
		<li
			className={
				deferred
					? "circle-item-deferred flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
					: "flex flex-col border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md"
			}
		>
			<div className="flex items-start justify-between gap-2 pb-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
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
					<Button type="button" size="sm" variant="outline" onClick={copyMissingList}>
						<LucideCopy className="size-3" />
						Copy
					</Button>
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
									<li key={release.id} className="font-mono">
										{release.content}
									</li>
								))}
							</ul>
						</section>
					))}
				</div>
			)}

			{item.notes && (
				<p className="mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm">
					{renderNotesWithLinks(item.notes)}
				</p>
			)}
		</li>
	);
}
