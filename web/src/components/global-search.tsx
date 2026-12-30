import { lazy, Suspense, useEffect, useState } from "react";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";

import type { GlobalSearchScope } from "@/types/global-search";

const GlobalSearchDialog = lazy(() =>
	import("@/components/global-search-dialog").then((mod) => ({
		default: mod.GlobalSearchDialog,
	})),
);

export function GlobalSearchTrigger({
	canAccessCollections = false,
}: {
	canAccessCollections?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [scope, setScope] = useState<GlobalSearchScope>("all");

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (
				e.key.toLowerCase() === "k" &&
				(e.ctrlKey || e.metaKey) &&
				e.shiftKey &&
				!e.altKey
			) {
				if (document.querySelector('dialog[open], [role="dialog"]')) {
					return;
				}
				e.preventDefault();
				setOpen(true);
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, []);

	const effectiveScope: GlobalSearchScope =
		!canAccessCollections && scope === "collections" ? "all" : scope;

	return (
		<>
			<Button
				type="button"
				size="icon-sm"
				variant="ghost"
				aria-label={m.global_search_trigger_aria()}
				title={m.global_search_trigger_aria()}
				onClick={() => setOpen(true)}
			>
				<span className="iconify size-3.5 lucide--search" aria-hidden="true" />
			</Button>

			{open && (
				<Suspense fallback={null}>
					<GlobalSearchDialog
						open={open}
						canAccessCollections={canAccessCollections}
						searchQuery={searchQuery}
						onSearchQueryChange={setSearchQuery}
						scope={effectiveScope}
						onScopeChange={setScope}
						onClose={() => setOpen(false)}
					/>
				</Suspense>
			)}
		</>
	);
}
