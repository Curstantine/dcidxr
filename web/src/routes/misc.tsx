import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/misc")({
	head: () => ({
		meta: [{ title: "#misc-sharing | Doujin Cafe Indexer" }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => search,
	loader: ({ context, deps }) => loadSharingRoute("misc", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, user } = Route.useRouteContext();
	const searchParams = Route.useSearch();

	return <SharingPage channel="misc" isAdmin={isAdmin} userName={user.name} {...searchParams} />;
}
