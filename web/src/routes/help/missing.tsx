import { createFileRoute, Link } from "@tanstack/react-router";

import { HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/missing")({
	head: () => ({
		meta: [{ title: "Help - Missing | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title="Help - Missing" backTo="/missing">
			<section aria-labelledby="missing-discography" className="space-y-2">
				<h2 id="missing-discography" className="font-medium">
					Missing discography
				</h2>
				<p className="text-muted-foreground">
					The{" "}
					<Link to="/missing" className="underline underline-offset-4">
						Missing
					</Link>{" "}
					page indexes missing releases, grouped by the quality needed:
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
							A lossless copy exists, but a 100% log CD rip with cuesheet and scans is
							still needed.
						</dd>
					</div>
				</dl>
			</section>
		</HelpShell>
	);
}
