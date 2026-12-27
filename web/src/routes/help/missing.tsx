import { createFileRoute, Link } from "@tanstack/react-router";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { HelpShell } from "@/components/help-shell";

import { renderRichMessage } from "@/utils/rich-text";

export const Route = createFileRoute("/help/missing")({
	head: () => ({
		meta: [{ title: m.meta_title_help_missing() }],
	}),
	beforeLoad: requireCollectionsAccess,
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title={m.help_missing_title()} backTo="/missing">
			<section aria-labelledby="missing-discography" className="space-y-2">
				<h2 id="missing-discography" className="font-medium">
					{m.help_missing_heading()}
				</h2>
				<p className="text-muted-foreground">
					{renderRichMessage(m.help_missing_intro(), {
						missing: (children) => (
							<Link to="/missing" className="underline underline-offset-4">
								{children}
							</Link>
						),
					})}
				</p>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_missing_any_dt()}</dt>
						<dd className="text-muted-foreground">{m.help_missing_any_dd()}</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_missing_lossless_dt()}</dt>
						<dd className="text-muted-foreground">{m.help_missing_lossless_dd()}</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.help_missing_log100_dt()}</dt>
						<dd className="text-muted-foreground">{m.help_missing_log100_dd()}</dd>
					</div>
				</dl>
			</section>
		</HelpShell>
	);
}
