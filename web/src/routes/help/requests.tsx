import { createFileRoute, Link } from "@tanstack/react-router";

import { HelpShell } from "@/components/help-shell";

export const Route = createFileRoute("/help/requests")({
	head: () => ({
		meta: [{ title: "Help - Requests | Doujin Cafe Indexer" }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	return (
		<HelpShell title="Help - Requests" backTo="/requests">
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
					<Link to="/upload" className="underline underline-offset-4">
						Upload
					</Link>
					,{" "}
					<Link to="/ost" className="underline underline-offset-4">
						OST
					</Link>
					, or{" "}
					<Link to="/misc" className="underline underline-offset-4">
						Misc
					</Link>
					. Admins can also manually link or unlink a fulfilling release when editing a
					request.
				</p>
			</section>
		</HelpShell>
	);
}
