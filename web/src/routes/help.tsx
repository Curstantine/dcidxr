import { createFileRoute, Link } from "@tanstack/react-router";

import { Button } from "@/components/button";
import { Kbd } from "@/components/kbd";

export const Route = createFileRoute("/help")({
	head: () => ({
		meta: [{ title: "Help | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<div className="mx-auto max-w-4xl px-2 pb-8">
			<nav
				aria-label="Primary"
				className="sticky top-0 z-50 flex h-10 items-center justify-between bg-background py-1.5 text-sm"
			>
				<div className="flex flex-1 items-center">
					<Button
						size="sm"
						variant="ghost"
						nativeButton={false}
						render={<Link to="/" />}
						className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
					>
						<span className="iconify size-3.5 lucide--arrow-left" aria-hidden="true" />
						<span>Back</span>
					</Button>
				</div>
				<h1 className="text-sm font-normal">Help</h1>
				<div className="flex-1" />
			</nav>

			<main className="mt-2 space-y-5 text-sm">
				<section aria-labelledby="how-to-search" className="space-y-2">
					<h2 id="how-to-search" className="font-medium">
						How to search
					</h2>
					<p className="text-muted-foreground">
						Press{" "}
						<span className="inline-flex items-center gap-0.5 align-middle">
							<Kbd>ctrl</Kbd>
							<Kbd>k</Kbd>
						</span>{" "}
						to focus the search bar and <Kbd>Enter</Kbd> to search. Websearch syntax,
						EN/romaji matching, and relevance ranking are supported across all search
						types:
					</p>
					<ul className="space-y-1 overflow-hidden rounded-md border border-border bg-card px-3 py-2 text-muted-foreground">
						<li>
							<code className="bg-accent px-1 py-0.5 text-foreground">
								touhou reitaisai
							</code>{" "}
							&mdash; matches both terms
						</li>
						<li>
							<code className="bg-accent px-1 py-0.5 text-foreground">
								&quot;undead corporation&quot;
							</code>{" "}
							&mdash; exact phrase
						</li>
						<li>
							<code className="bg-accent px-1 py-0.5 text-foreground">
								iosys OR alstroemeria
							</code>{" "}
							&mdash; either term (uppercase{" "}
							<code className="bg-accent px-1 py-0.5 text-foreground">OR</code>)
						</li>
						<li>
							<code className="bg-accent px-1 py-0.5 text-foreground">
								imperial circus -dead
							</code>{" "}
							&mdash; exclude a term
						</li>
					</ul>
				</section>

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
								Matches release names only using full-text search and
								case-insensitive substring matching; filters each circle&apos;s
								releases to matches.
							</dd>
						</div>
						<div className="px-3 py-2">
							<dt className="font-medium">Artist / Title / Event (Sharing)</dt>
							<dd className="text-muted-foreground">
								Matches the selected field on sharing channels using both full-text
								search and case-insensitive substring matching.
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

				<section aria-labelledby="missing-discography" className="space-y-2">
					<h2 id="missing-discography" className="font-medium">
						Missing discography
					</h2>
					<p className="text-muted-foreground">
						The{" "}
						<Link to="/missing" className="underline underline-offset-4">
							Missing
						</Link>{" "}
						page indexes missing releases from{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">
							#missing-discogs
						</code>
						, grouped by the quality needed:
					</p>
					<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
						<div className="px-3 py-2">
							<dt className="font-medium">Any Format</dt>
							<dd className="text-muted-foreground">
								No rip is currently archived at all.
							</dd>
						</div>
						<div className="px-3 py-2">
							<dt className="font-medium">Lossless</dt>
							<dd className="text-muted-foreground">
								Only a lossy rip is archived; a lossless copy is still needed.
							</dd>
						</div>
						<div className="px-3 py-2">
							<dt className="font-medium">100% Log</dt>
							<dd className="text-muted-foreground">
								A lossless copy exists, but a 100% log CD rip with cuesheet and
								scans is still needed.
							</dd>
						</div>
					</dl>
				</section>

				<section aria-labelledby="sharing-channels" className="space-y-2">
					<h2 id="sharing-channels" className="font-medium">
						Sharing channels
					</h2>
					<p className="text-muted-foreground">
						Individual release uploads are indexed from{" "}
						<Link to="/upload" className="underline underline-offset-4">
							Upload
						</Link>{" "}
						(
						<code className="bg-accent px-1 py-0.5 text-foreground">
							#upload-sharing
						</code>
						),{" "}
						<Link to="/ost" className="underline underline-offset-4">
							OST
						</Link>{" "}
						(<code className="bg-accent px-1 py-0.5 text-foreground">#ost-sharing</code>
						), and{" "}
						<Link to="/misc" className="underline underline-offset-4">
							Misc
						</Link>{" "}
						(
						<code className="bg-accent px-1 py-0.5 text-foreground">#misc-sharing</code>
						). Results are sorted newest-first by default and can be filtered by{" "}
						<strong>Lossless</strong>, <strong>Lossy</strong>, or <strong>Other</strong>{" "}
						formats, or searched by <strong>Artist</strong>, <strong>Title</strong>, or{" "}
						<strong>Event</strong>.
					</p>
				</section>

				<section aria-labelledby="upload-requests-guide" className="space-y-2">
					<h2 id="upload-requests-guide" className="font-medium">
						Upload requests
					</h2>
					<p className="text-muted-foreground">
						The{" "}
						<Link to="/requests" className="underline underline-offset-4">
							Requests
						</Link>{" "}
						page lets anyone request a release for the community to share. Click{" "}
						<strong>Fulfill</strong> on an open request to prefill a submission to{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">
							#upload-sharing
						</code>
						,{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">#ost-sharing</code>,
						or{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">#misc-sharing</code>
						. Admins can also manually link or unlink a fulfilling release when editing
						a request.
					</p>
				</section>

				<section aria-labelledby="changelog-guide" className="space-y-2">
					<h2 id="changelog-guide" className="font-medium">
						Changelog
					</h2>
					<p className="text-muted-foreground">
						The{" "}
						<Link to="/changelog" className="underline underline-offset-4">
							Changelog
						</Link>{" "}
						page indexes updates made to{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">#collections</code>{" "}
						from{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">#change-log</code>,
						filterable by action (<strong>Added</strong>, <strong>Re-tagged</strong>,{" "}
						<strong>Updated</strong>, <strong>Changed</strong>, <strong>Removed</strong>
						) and searchable by circle or release name.
					</p>
				</section>
			</main>
		</div>
	);
}
