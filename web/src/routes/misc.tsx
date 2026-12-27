import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/misc")({
	head: () => ({
		meta: [{ title: m.meta_title_misc() }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => search,
	loader: ({ context, deps }) => loadSharingRoute("misc", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections, user } = Route.useRouteContext();
	const searchParams = Route.useSearch();

	return (
		<SharingPage
			channel="misc"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			userName={user.name}
			{...searchParams}
		/>
	);
}
