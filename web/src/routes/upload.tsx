import { createFileRoute } from "@tanstack/react-router";

import { requireSession } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { loadSharingRoute, SharingPage } from "@/components/sharing-page";

import { sharingRouteSearchInput } from "@/queries/sharing";

export const Route = createFileRoute("/upload")({
	head: () => ({
		meta: [{ title: m.meta_title_upload() }],
	}),
	validateSearch: sharingRouteSearchInput,
	loaderDeps: ({ search }) => search,
	loader: ({ context, deps }) => loadSharingRoute("upload", context, deps),
	beforeLoad: requireSession,
	component: RouteComponent,
});

function RouteComponent() {
	const { isAdmin, canAccessCollections, user } = Route.useRouteContext();
	const searchParams = Route.useSearch();

	return (
		<SharingPage
			channel="upload"
			isAdmin={isAdmin}
			canAccessCollections={canAccessCollections}
			userName={user.name}
			{...searchParams}
		/>
	);
}
