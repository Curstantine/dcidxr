import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/ost")({
	head: () => ({
		meta: [{ title: "#ost-sharing | Doujin Cafe Indexer" }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		format: search.format,
	}),
	loader: ({ context, deps }) => loadSharingRoute("ost", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, user } = Route.useRouteContext();
	const { search, searchType, format } = Route.useSearch({
		select: ({ search, searchType, format }) => ({ search, searchType, format }),
	});

	return (
		<SharingPage
			channel="ost"
			isAdmin={isAdmin}
			userName={user.name}
			search={search}
			searchType={searchType}
			format={format}
		/>
	);
}
