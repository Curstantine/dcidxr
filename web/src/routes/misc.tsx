import { noop } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { getSession } from "@/auth/func";

import { SharingPage } from "@/components/sharing-page";

import { channelMetaQueryOptions } from "@/queries/meta";
import { sharingInfiniteQueryOptions, sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/misc")({
	head: () => ({
		meta: [{ title: "#misc-sharing | Doujin Cafe Indexer" }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		searchType: search.searchType,
		format: search.format,
	}),
	loader: async ({ context, deps }) => {
		context.queryClient.query(channelMetaQueryOptions("last_misc_indexed")).catch(noop);
		return context.queryClient
			.infiniteQuery(
				sharingInfiniteQueryOptions({
					channel: "misc",
					search: deps.search,
					searchType: deps.searchType,
					format: deps.format,
				}),
			)
			.catch(noop);
	},
	beforeLoad: async () => {
		const session = await getSession();
		if (!session) throw redirect({ to: "/auth/login" });

		return { user: session.user, isAdmin: session.isAdmin };
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin } = Route.useRouteContext();
	const { search, searchType, format } = Route.useSearch({
		select: ({ search, searchType, format }) => ({ search, searchType, format }),
	});

	return (
		<SharingPage
			channel="misc"
			isAdmin={isAdmin}
			search={search}
			searchType={searchType}
			format={format}
		/>
	);
}
