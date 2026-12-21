import { createFileRoute } from "@tanstack/react-router";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { HelpSearchSection, HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/collections")({
	head: () => ({
		meta: [{ title: m.meta_title_help_collections() }],
	}),
	beforeLoad: requireCollectionsAccess,
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title={m.help_collections_title()} backTo="/">
			<HelpSearchSection />

			<p>
				Select a circle name to expand or collapse its releases and information links. Only
				one circle can be expanded at a time.
			</p>

			<section aria-labelledby="search-types" className="space-y-2">
				<h2 id="search-types" className="font-medium">
					{m.help_collections_search_types()}
				</h2>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_collections_type_all_dt()}</dt>
						<dd className="text-muted-foreground">
							{m.help_collections_type_all_dd()}
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_collections_type_circles_dt()}</dt>
						<dd className="text-muted-foreground">
							{m.help_collections_type_circles_dd()}
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_collections_type_releases_dt()}</dt>
						<dd className="text-muted-foreground">
							{m.help_collections_type_releases_dd()}
						</dd>
					</div>
				</dl>
			</section>

			<section aria-labelledby="tracks-toggle" className="space-y-2">
				<h2 id="tracks-toggle" className="font-medium">
					{m.help_collections_tracks_toggle()}
				</h2>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_collections_tracks_exclude_dt()}</dt>
						<dd className="text-muted-foreground">
							{m.help_collections_tracks_exclude_dd()}
						</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_collections_tracks_include_dt()}</dt>
						<dd className="text-muted-foreground">
							{m.help_collections_tracks_include_dd()}
						</dd>
					</div>
				</dl>
			</section>
		</HelpShell>
	);
}
