import { createFileRoute, Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { LocaleSelector } from "@/components/locale-selector";

import { renderRichMessage } from "@/utils/rich-text";

import type { ReactNode } from "react";

const strongTag = (children: ReactNode) => (
	<strong className="font-medium text-foreground">{children}</strong>
);
const codeTag = (children: ReactNode) => (
	<code className="bg-accent px-1 py-0.5 text-foreground">{children}</code>
);

export const Route = createFileRoute("/legal")({
	head: () => ({
		meta: [{ title: m.meta_title_legal() }],
	}),
	component: RouteComponent,
});

function RouteComponent() {
	const authoritativeNote = m.legal_authoritative_note().trim();

	return (
		<div className="mx-auto max-w-4xl px-2 pb-8">
			<nav
				aria-label={m.nav_primary_aria()}
				className="sticky top-0 z-50 flex h-10 items-center justify-between gap-2 bg-background py-1.5 text-sm"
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
						<span>{m.common_back()}</span>
					</Button>
				</div>
				<h1 className="truncate text-sm font-normal">{m.legal_title()}</h1>
				<div className="flex flex-1 items-center justify-end">
					<LocaleSelector side="bottom" />
				</div>
			</nav>

			<main className="mt-1 space-y-8 text-sm">
				{authoritativeNote ? (
					<p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
						{authoritativeNote}
					</p>
				) : null}

				<section aria-labelledby="privacy" className="space-y-3">
					<div className="space-y-1">
						<h2 id="privacy" className="text-base font-medium">
							{m.legal_privacy_heading()}
						</h2>
						<p className="text-muted-foreground">{m.legal_privacy_intro()}</p>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">{m.legal_info_heading()}</h3>
						<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
							<li>{renderRichMessage(m.legal_info_auth(), { strong: strongTag })}</li>
							<li>
								{renderRichMessage(m.legal_info_cookies(), { strong: strongTag })}
							</li>
							<li>
								{renderRichMessage(m.legal_info_prefs(), {
									strong: strongTag,
									code: codeTag,
								})}
							</li>
							<li>{renderRichMessage(m.legal_info_push(), { strong: strongTag })}</li>
						</ul>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">{m.legal_sharing_heading()}</h3>
						<p className="text-muted-foreground">{m.legal_sharing_body()}</p>
					</div>
				</section>

				<section aria-labelledby="terms" className="space-y-3">
					<div className="space-y-1">
						<h2 id="terms" className="text-base font-medium">
							{m.legal_terms_heading()}
						</h2>
						<p className="text-muted-foreground">{m.legal_terms_intro()}</p>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">{m.legal_access_heading()}</h3>
						<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
							<li>{m.legal_access_1()}</li>
							<li>{m.legal_access_2()}</li>
							<li>{m.legal_access_3()}</li>
						</ul>
					</div>

					<div className="space-y-2">
						<h3 className="font-medium">{m.legal_availability_heading()}</h3>
						<p className="text-muted-foreground">{m.legal_availability_body()}</p>
					</div>
				</section>
			</main>
		</div>
	);
}
