import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/ost")({
	head: () => ({
		meta: [{ title: m.meta_title_ost() }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => search,
	loader: ({ context, deps }) => loadSharingRoute("ost", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections, user } = Route.useRouteContext();
	const searchParams = Route.useSearch();

	return (
		<SharingPage
			channel="ost"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			userName={user.name}
			{...searchParams}
		/>
	);
}
