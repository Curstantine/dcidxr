import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/misc")({
	head: () => ({
		meta: [{ title: "#misc-sharing | Doujin Cafe Indexer" }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		format: search.format,
		sort: search.sort,
	}),
	loader: ({ context, deps }) => loadSharingRoute("misc", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, user } = Route.useRouteContext();
	const { search, searchType, format, sort } = Route.useSearch({
		select: ({ search, searchType, format, sort }) => ({ search, searchType, format, sort }),
	});

	return (
		<SharingPage
			channel="misc"
			isAdmin={isAdmin}
			userName={user.name}
			search={search}
			searchType={searchType}
			format={format}
			sort={sort}
		/>
	);
}
