import { createFileRoute, Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

import { HelpSearchSection, HelpShell } from "@/components/help-shell";

import { renderRichMessage } from "@/utils/rich-text";

import type { ReactNode } from "react";

const strongTag = (children: ReactNode) => <strong>{children}</strong>;

export const Route = createFileRoute("/help/sharing")({
	head: () => ({
		meta: [{ title: m.meta_title_help_sharing() }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title={m.help_sharing_title()} backTo="/upload" useHistoryBack>
			<section aria-labelledby="sharing-channels" className="space-y-2">
				<h2 id="sharing-channels" className="font-medium">
					{m.help_sharing_heading()}
				</h2>
				<p className="text-muted-foreground">
					{renderRichMessage(m.help_sharing_intro(), {
						upload: (children) => (
							<Link to="/upload" className="underline underline-offset-4">
								{children}
							</Link>
						),
						ost: (children) => (
							<Link to="/ost" className="underline underline-offset-4">
								{children}
							</Link>
						),
						misc: (children) => (
							<Link to="/misc" className="underline underline-offset-4">
								{children}
							</Link>
						),
						strong: strongTag,
					})}
				</p>
				<dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
					<div className="px-3 py-2">
						<dt className="font-medium">{m.nav_upload()}</dt>
						<dd className="text-muted-foreground">{m.help_sharing_upload_dd()}</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.nav_ost()}</dt>
						<dd className="text-muted-foreground">{m.help_sharing_ost_dd()}</dd>
					</div>
					<div className="px-3 py-2">
						<dt className="font-medium">{m.nav_misc()}</dt>
						<dd className="text-muted-foreground">{m.help_sharing_misc_dd()}</dd>
					</div>
				</dl>
			</section>

			<HelpSearchSection
				description={renderRichMessage(m.help_sharing_search_desc(), {
					strong: strongTag,
				})}
			/>
		</HelpShell>
	);
}
