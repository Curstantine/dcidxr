import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/upload")({
	head: () => ({
		meta: [{ title: "#upload-sharing | Doujin Cafe Indexer" }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		format: search.format,
		sort: search.sort,
	}),
	loader: ({ context, deps }) => loadSharingRoute("upload", context, deps),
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
			channel="upload"
			isAdmin={isAdmin}
			userName={user.name}
			search={search}
			searchType={searchType}
			format={format}
			sort={sort}
		/>
	);
}
