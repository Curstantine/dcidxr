import { createFileRoute } from "@tanstack/react-router";

import { HelpSearchSection, HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/collections")({
	head: () => ({
		meta: [{ title: "Help - Collections | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title="Help - Collections" backTo="/">
			<HelpSearchSection />

			<section aria-labelledby="search-types" className="space-y-2">
				<h2 id="search-types" className="font-medium">
					Search types
				</h2>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">All (default)</dt>
						<dd className="text-muted-foreground">
							Full-text search across circles, releases, and tracks, ranked by
							relevance. Supports the operators above as well as CJK and EN/romaji
							queries (romaji matches kana/kanji names).
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">Circles</dt>
						<dd className="text-muted-foreground">
							Matches circle names only using both full-text search (websearch
							operators, romaji &rarr; Japanese) and case-insensitive substring
							matching.
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">Releases</dt>
						<dd className="text-muted-foreground">
							Matches release names only using full-text search and case-insensitive
							substring matching; filters each circle&apos;s releases to matches.
						</dd>
					</div>
				</dl>
			</section>

			<section aria-labelledby="tracks-toggle" className="space-y-2">
				<h2 id="tracks-toggle" className="font-medium">
					Exclude / Include tracks
				</h2>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">Exclude tracks (default)</dt>
						<dd className="text-muted-foreground">
							Hides tracklists for compact results and faster loading.
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">Include tracks</dt>
						<dd className="text-muted-foreground">
							Fetches and displays the alphabetically sorted tracklist for each
							release.
						</dd>
					</div>
				</dl>
			</section>
		</HelpShell>
	);
}
