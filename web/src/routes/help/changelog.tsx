import { createFileRoute, Link } from "@tanstack/react-router";

import { requireCollectionsAccess } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { HelpShell } from "@/components/help-shell";

import { renderRichMessage } from "@/utils/rich-text";

export const Route = createFileRoute("/help/changelog")({
	head: () => ({
		meta: [{ title: m.meta_title_help_changelog() }],
	}),
	beforeLoad: requireCollectionsAccess,
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title={m.help_changelog_title()} backTo="/changelog">
			<section aria-labelledby="changelog-guide" className="space-y-2">
				<h2 id="changelog-guide" className="font-medium">
					{m.help_changelog_heading()}
				</h2>
				<p className="text-muted-foreground">
					{renderRichMessage(m.help_changelog_intro(), {
						changelog: (children) => (
							<Link to="/changelog" className="underline underline-offset-4">
								{children}
							</Link>
						),
						collections: (children) => (
							<Link to="/" className="underline underline-offset-4">
								{children}
							</Link>
						),
						strong: (children) => <strong>{children}</strong>,
					})}
				</p>
			</section>
		</HelpShell>
	);
}
