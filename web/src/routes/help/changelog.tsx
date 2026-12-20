import { createFileRoute, Link } from "@tanstack/react-router";

import { HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/changelog")({
	head: () => ({
		meta: [{ title: "Help - Changelog | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title="Help - Changelog" backTo="/changelog">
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
					<Link to="/" className="underline underline-offset-4">
						Collections
					</Link>
					, filterable by action (<strong>Added</strong>, <strong>Re-tagged</strong>,{" "}
					<strong>Updated</strong>, <strong>Changed</strong>, <strong>Removed</strong>)
					and searchable by circle or release name.
				</p>
			</section>
		</HelpShell>
	);
}
