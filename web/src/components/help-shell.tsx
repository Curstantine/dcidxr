import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";

import { Button } from "@/components/button";
import { Kbd } from "@/components/kbd";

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
				aria-label="Primary"
				className="sticky top-0 z-50 flex h-10 items-center justify-between bg-background py-1.5 text-sm"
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
							<span>Back</span>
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
							<span>Back</span>
						</Button>
					)}
				</div>
				<h1 className="truncate text-sm font-normal">{title}</h1>
				<div className="flex-1" />
			</nav>

			<main className="mt-2 space-y-5 text-sm">{children}</main>
		</div>
	);
}

type HelpSearchSectionProps = {
	description?: ReactNode;
};

export function HelpSearchSection({
	description = "Websearch syntax, EN/romaji matching, and relevance ranking are supported across all search types:",
}: HelpSearchSectionProps) {
	return (
		<section aria-labelledby="how-to-search" className="space-y-2">
			<h2 id="how-to-search" className="font-medium">
				How to search
			</h2>
			<p className="text-muted-foreground">
				Press{" "}
				<span className="inline-flex items-center gap-0.5 align-middle">
					<Kbd>ctrl</Kbd>
					<Kbd>k</Kbd>
				</span>{" "}
				to focus the search bar and <Kbd>Enter</Kbd> to search. {description}
			</p>
			<ul className="space-y-1 overflow-hidden rounded-md border border-border bg-card px-3 py-2 text-muted-foreground">
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">touhou reitaisai</code>{" "}
					&mdash; matches both terms
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">alstro</code> &mdash;
					prefix match (matches{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">Alstroemeria</code>)
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">
						&quot;undead corporation&quot;
					</code>{" "}
					&mdash; exact phrase
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">
						iosys OR alstroemeria
					</code>{" "}
					&mdash; either term (uppercase{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">OR</code>)
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">
						imperial circus -dead
					</code>{" "}
					&mdash; exclude a term
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">
						touhou -&quot;arrange cd&quot;
					</code>{" "}
					&mdash; exclude a phrase
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">
						iosys OR alstroemeria -instrumental
					</code>{" "}
					&mdash; combine operators (note: parentheses are ignored)
				</li>
				<li>
					<code className="bg-accent px-1 py-0.5 text-foreground">touhou</code> /{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">東方</code> &mdash;
					romaji and Japanese both match indexed names
				</li>
			</ul>
		</section>
	);
}
