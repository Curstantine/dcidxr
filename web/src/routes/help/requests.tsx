import { createFileRoute, Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

import { HelpShell } from "@/components/help-shell";

import { renderRichMessage } from "@/utils/rich-text";

export const Route = createFileRoute("/help/requests")({
	head: () => ({
		meta: [{ title: m.meta_title_help_requests() }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title={m.help_requests_title()} backTo="/requests">
			<section aria-labelledby="upload-requests-guide" className="space-y-2">
				<h2 id="upload-requests-guide" className="font-medium">
					{m.help_requests_heading()}
				</h2>
				<p className="text-muted-foreground">
					{renderRichMessage(m.help_requests_intro(), {
						requests: (children) => (
							<Link to="/requests" className="underline underline-offset-4">
								{children}
							</Link>
						),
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
						strong: (children) => <strong>{children}</strong>,
					})}
				</p>
			</section>
		</HelpShell>
	);
}
