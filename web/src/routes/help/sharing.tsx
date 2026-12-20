import { createFileRoute, Link } from "@tanstack/react-router";

import { HelpSearchSection, HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/sharing")({
	head: () => ({
		meta: [{ title: "Help - Sharing | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title="Help - Sharing" backTo="/upload" useHistoryBack>
			<section aria-labelledby="sharing-channels" className="space-y-2">
				<h2 id="sharing-channels" className="font-medium">
					Sharing channels
				</h2>
				<p className="text-muted-foreground">
					Individual release uploads are indexed under{" "}
					<Link to="/upload" className="underline underline-offset-4">
						Upload
					</Link>
					,{" "}
					<Link to="/ost" className="underline underline-offset-4">
						OST
					</Link>
					, and{" "}
					<Link to="/misc" className="underline underline-offset-4">
						Misc
					</Link>
					. Results are sorted newest-first by default and can be filtered by{" "}
					<strong>Lossless</strong>, <strong>Lossy</strong>, or <strong>Other</strong>{" "}
					formats, or searched by <strong>Artist</strong>, <strong>Title</strong>, or{" "}
					<strong>Event</strong>.
				</p>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">Upload</dt>
						<dd className="text-muted-foreground">
							Channel dedicated to sharing Doujin music specifically; use the other
							channels for non-doujin releases.
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">OST</dt>
						<dd className="text-muted-foreground">OST, soundtracks, and game rips.</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">Misc</dt>
						<dd className="text-muted-foreground">
							Albums produced and released commercially.
						</dd>
					</div>
				</dl>
			</section>

			<HelpSearchSection
				description={
					<>
						Websearch syntax and EN/romaji matching are supported across{" "}
						<strong>All</strong>, <strong>Artist</strong>, <strong>Title</strong>, and{" "}
						<strong>Event</strong>:
					</>
				}
			/>
		</HelpShell>
	);
}
