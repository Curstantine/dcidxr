import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { Kbd } from "@/components/kbd";
import { LocaleSelector } from "@/components/locale-selector";

import { renderRichMessage } from "@/utils/rich-text";

import type { ReactNode } from "react";

export type HelpBackTo =
	| "/"
	| "/missing"
	| "/upload"
	| "/ost"
	| "/misc"
	| "/requests"
	| "/changelog";

type HelpShellProps = {
	title: string;
	backTo: HelpBackTo;
	useHistoryBack?: boolean;
	children: ReactNode;
};

export function HelpShell({ title, backTo, useHistoryBack = false, children }: HelpShellProps) {
	const router = useRouter();
	const canGoBack = useCanGoBack();

	return (
		<div className="mx-auto max-w-4xl px-2 pb-8">
			<nav
				aria-label={m.nav_primary_aria()}
				className="sticky top-0 z-50 flex h-10 items-center justify-between gap-2 bg-background py-1.5 text-sm"
			>
				<div className="flex flex-1 items-center">
					{useHistoryBack && canGoBack ? (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => router.history.back()}
							className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
						>
							<span
								className="iconify size-3.5 lucide--arrow-left"
								aria-hidden="true"
							/>
							<span>{m.common_back()}</span>
						</Button>
					) : (
						<Button
							size="sm"
							variant="ghost"
							nativeButton={false}
							render={<Link to={backTo} />}
							className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
						>
							<span
								className="iconify size-3.5 lucide--arrow-left"
								aria-hidden="true"
							/>
							<span>{m.common_back()}</span>
						</Button>
					)}
				</div>
				<h1 className="truncate text-sm font-normal">{title}</h1>
				<div className="flex flex-1 items-center justify-end">
					<LocaleSelector side="bottom" />
				</div>
			</nav>

			<main className="mt-2 space-y-5 text-sm">{children}</main>
		</div>
	);
}

type HelpSearchSectionProps = {
	description?: ReactNode;
};

const codeTag = (children: ReactNode) => (
	<code className="bg-accent px-1 py-0.5 text-foreground">{children}</code>
);

export function HelpSearchSection({ description }: HelpSearchSectionProps) {
	const introParts = renderRichMessage(m.help_search_intro({ description: "{description}" }), {
		kbd: (children) => <Kbd>{children}</Kbd>,
		enter: (children) => <Kbd>{children}</Kbd>,
	});

	const resolvedDescription = description ?? m.help_search_default_desc();

	const examples = [
		m.help_search_ex_and(),
		m.help_search_ex_prefix(),
		m.help_search_ex_phrase(),
		m.help_search_ex_or(),
		m.help_search_ex_exclude(),
		m.help_search_ex_exclude_phrase(),
		m.help_search_ex_combine(),
		m.help_search_ex_romaji(),
	];

	return (
		<section aria-labelledby="how-to-search" className="space-y-2">
			<h2 id="how-to-search" className="font-medium">
				{m.help_how_to_search()}
			</h2>
			<p className="text-muted-foreground">
				{introParts.map((part, idx) =>
					typeof part === "string" && part.includes("{description}") ? (
						<span key={idx}>
							{part.split("{description}")[0]}
							{resolvedDescription}
							{part.split("{description}")[1]}
						</span>
					) : (
						<span key={idx}>{part}</span>
					),
				)}
			</p>
			<ul className="space-y-1 overflow-hidden rounded-md border border-border bg-card px-3 py-2 text-muted-foreground">
				{examples.map((ex, idx) => (
					<li key={idx}>{renderRichMessage(ex, { code: codeTag })}</li>
				))}
			</ul>
		</section>
	);
}
