import { createFileRoute, Link } from "@tanstack/react-router";

import { Button } from "@/components/button";

export const Route = createFileRoute("/legal")({
	head: () => ({
		meta: [{ title: "Privacy & Terms | Doujin Cafe Indexer" }],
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
				<h1 className="text-sm font-normal">Privacy &amp; Terms</h1>
				<div className="flex-1" />
			</nav>

			<main className="mt-1 space-y-8 text-sm">
				<section aria-labelledby="privacy" className="space-y-3">
					<div className="space-y-1">
						<h2 id="privacy" className="text-base font-medium">
							Privacy Policy
						</h2>
						<p className="text-muted-foreground">
							Doujin Cafe Indexer collects only the minimum information needed to
							authenticate community members and run the service.
						</p>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">Information we collect</h3>
						<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
							<li>
								<strong className="font-medium text-foreground">
									Account &amp; authentication data:
								</strong>{" "}
								When you sign in, we store your account identifier, display name,
								and Discord server/role membership status used to verify access. We
								do not collect your email address.
							</li>
							<li>
								<strong className="font-medium text-foreground">
									Session cookies:
								</strong>{" "}
								Essential cookies are used to keep you signed in and protect
								authentication requests. We do not use advertising or third-party
								tracking cookies.
							</li>
							<li>
								<strong className="font-medium text-foreground">
									Browser preferences:
								</strong>{" "}
								UI settings (such as cover visibility) are stored locally in your
								browser via{" "}
								<code className="bg-accent px-1 py-0.5 text-foreground">
									localStorage
								</code>{" "}
								and are not sent to external analytics services.
							</li>
							<li>
								<strong className="font-medium text-foreground">
									Favorites &amp; push notifications:
								</strong>{" "}
								Your favorited collection circles, notification preferences, and
								(when you opt in) browser Web Push subscription endpoints and
								encryption keys are stored with your account solely to deliver
								release notifications and can be removed at any time in notification
								settings.
							</li>
						</ul>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">Data sharing &amp; retention</h3>
						<p className="text-muted-foreground">
							We do not sell or rent your personal information. Account data is
							retained while your account remains active and may be removed upon
							request through the community administrators.
						</p>
					</div>
				</section>

				<section aria-labelledby="terms" className="space-y-3">
					<div className="space-y-1">
						<h2 id="terms" className="text-base font-medium">
							Terms of Service
						</h2>
						<p className="text-muted-foreground">
							By accessing or using Doujin Cafe Indexer, you agree to the terms below.
						</p>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">Access &amp; acceptable use</h3>
						<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
							<li>
								Access is restricted to authorized members of the Doujin Cafe
								community. Keep your credentials secure and do not share access.
							</li>
							<li>
								Do not attempt to bypass authentication, role checks, or rate
								limits, or scrape and disrupt the service.
							</li>
							<li>
								Use the indexed metadata solely for personal reference within the
								community.
							</li>
						</ul>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">Availability &amp; changes</h3>
						<p className="text-muted-foreground">
							The service is provided &ldquo;as is&rdquo; without warranties of any
							kind. Features, indexed data, or access requirements may be updated,
							suspended, or discontinued at any time.
						</p>
					</div>
				</section>
			</main>
		</div>
	);
}
