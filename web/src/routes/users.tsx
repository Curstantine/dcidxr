import { noop, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";

import { requireAdmin } from "@/auth/func";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/empty";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { ResultsFallback } from "@/components/results-list";
import { SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { SortSelect } from "@/components/sort-select";
import { UserCard } from "@/components/users/user-card";

import { usersQueryOptions, usersSearchInput } from "@/queries/users";

import { getUserProviderItems } from "@/utils/grammar";

import { DEFAULT_SORT, type SortOption } from "@/types/sort";
import type { UserItem, UserProviderFilter } from "@/types/users";

import { useSearchNavigation } from "@/hooks/use-search-navigation";

const CreateUserDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.CreateUserDialog,
	})),
);
const ResetPasswordDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.ResetPasswordDialog,
	})),
);
const ChangeUserRoleDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.ChangeUserRoleDialog,
	})),
);
const RevokeSessionsDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.RevokeSessionsDialog,
	})),
);
const DeleteUserDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.DeleteUserDialog,
	})),
);

export const Route = createFileRoute("/users")({
	head: () => ({
		meta: [{ title: m.meta_title_users() }],
	}),
	validateSearch: usersSearchInput,
	loader: async ({ context }) => {
		return context.queryClient.query(usersQueryOptions()).catch(noop);
	},
	beforeLoad: requireAdmin,
	component: RouteComponent,
});

function RouteComponent() {
	const [createOpen, setCreateOpen] = useState(false);
	const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
	const [roleTarget, setRoleTarget] = useState<UserItem | null>(null);
	const [revokeTarget, setRevokeTarget] = useState<UserItem | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<UserItem | null>(null);

	return (
		<PageShell
			current="users"
			isAdmin
			canAccessCollections
			title={m.users_title()}
			skipTo="#users"
			skipLabel={m.nav_skip_users()}
			footer={
				<Suspense fallback={null}>
					<FooterSummary />
				</Suspense>
			}
		>
			<Toolbar onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<ResultsFallback />}>
				<UsersList
					onResetPassword={setResetTarget}
					onToggleRole={setRoleTarget}
					onRevokeSessions={setRevokeTarget}
					onDelete={setDeleteTarget}
				/>
			</Suspense>

			{createOpen && (
				<Suspense fallback={null}>
					<CreateUserDialog open onClose={() => setCreateOpen(false)} />
				</Suspense>
			)}
			{resetTarget !== null && (
				<Suspense fallback={null}>
					<ResetPasswordDialog user={resetTarget} onClose={() => setResetTarget(null)} />
				</Suspense>
			)}
			{roleTarget !== null && (
				<Suspense fallback={null}>
					<ChangeUserRoleDialog user={roleTarget} onClose={() => setRoleTarget(null)} />
				</Suspense>
			)}
			{revokeTarget !== null && (
				<Suspense fallback={null}>
					<RevokeSessionsDialog
						user={revokeTarget}
						onClose={() => setRevokeTarget(null)}
					/>
				</Suspense>
			)}
			{deleteTarget !== null && (
				<Suspense fallback={null}>
					<DeleteUserDialog user={deleteTarget} onClose={() => setDeleteTarget(null)} />
				</Suspense>
			)}
		</PageShell>
	);
}

function FooterSummary() {
	const { data } = useSuspenseQuery(usersQueryOptions());

	return (
		<section className="flex flex-col">
			<h2 className="text-foreground">{m.common_summary()}</h2>
			<span className="text-xs text-muted-foreground">
				{m.users_total({ count: data.summary.total })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.users_email_accounts({ count: data.summary.emailCount })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.users_discord_accounts({ count: data.summary.discordCount })}
			</span>
			<span className="text-xs text-muted-foreground">
				{m.users_active_sessions({ count: data.summary.activeSessions })}
			</span>
		</section>
	);
}

function Toolbar({ onOpenCreate }: { onOpenCreate: () => void }) {
	const { search, provider, sort } = Route.useSearch();

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/users",
		debouncerKey: "HandleUsersSearchChange",
		currentSearch: { search, provider, sort },
	});

	return (
		<SearchBar
			onSubmit={handleSubmit}
			className="grid-cols-[7rem_1fr_auto] items-center gap-1 md:grid-cols-[7rem_1fr_9.5rem_auto]"
		>
			<FilterSelect<UserProviderFilter>
				name="provider"
				items={getUserProviderItems()}
				value={provider}
				ariaLabel={m.users_provider_aria()}
				placeholder={m.common_provider()}
				onValueChange={(value) => navigateWithSearch({ provider: value })}
			/>

			<SearchInput
				id="users-search-input"
				label={m.users_search_label()}
				inputRef={inputRef}
				placeholder={m.users_search_placeholder()}
				defaultValue={search}
				className="col-span-2 md:col-span-1"
				onChange={(value) => queueSearchPreload.maybeExecute(value)}
			/>

			<SortSelect
				value={sort ?? DEFAULT_SORT}
				showRelevance={false}
				triggerClassName="col-span-2 md:col-span-1"
				onValueChange={(value) => navigateWithSearch({ sort: value })}
			/>

			<Button
				type="button"
				size="default"
				onClick={onOpenCreate}
				className="justify-self-end"
			>
				<span className="iconify size-3.5 lucide--user-plus" aria-hidden="true" />
				{m.users_create()}
			</Button>
		</SearchBar>
	);
}

function compareUsers(a: UserItem, b: UserItem, sort: SortOption): number {
	const idCmp = a.id.localeCompare(b.id);
	switch (sort) {
		case "name_asc": {
			const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
			return cmp !== 0 ? cmp : idCmp;
		}
		case "name_desc": {
			const cmp = b.name.toLowerCase().localeCompare(a.name.toLowerCase());
			return cmp !== 0 ? cmp : -idCmp;
		}
		case "created_asc": {
			const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
			return diff !== 0 ? diff : idCmp;
		}
		case "created_desc": {
			const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
			return diff !== 0 ? diff : -idCmp;
		}
		case "updated_asc": {
			const diff = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
			return diff !== 0 ? diff : idCmp;
		}
		case "updated_desc": {
			const diff = new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
			return diff !== 0 ? diff : -idCmp;
		}
	}
}

function UsersList({
	onResetPassword,
	onToggleRole,
	onRevokeSessions,
	onDelete,
}: {
	onResetPassword: (user: UserItem) => void;
	onToggleRole: (user: UserItem) => void;
	onRevokeSessions: (user: UserItem) => void;
	onDelete: (user: UserItem) => void;
}) {
	const { search, provider, sort } = Route.useSearch();
	const { data } = useSuspenseQuery(usersQueryOptions());
	const effectiveSort = sort ?? DEFAULT_SORT;
	const normalizedSearch = search?.toLowerCase() ?? "";
	const filteredUsers = data.users
		.filter((user) => {
			const matchesProvider = provider === "all" || user.providers.includes(provider);
			const matchesSearch =
				normalizedSearch.length === 0 ||
				user.name.toLowerCase().includes(normalizedSearch) ||
				user.email.toLowerCase().includes(normalizedSearch);
			return matchesProvider && matchesSearch;
		})
		.sort((a, b) => compareUsers(a, b, effectiveSort));

	return (
		<section id="users" tabIndex={-1} className="mt-2 flex flex-col gap-2">
			{filteredUsers.length > 0 ? (
				<ul>
					{filteredUsers.map((user, idx) => (
						<UserCard
							key={user.id}
							user={user}
							deferred={idx >= 10}
							onResetPassword={onResetPassword}
							onToggleRole={onToggleRole}
							onRevokeSessions={onRevokeSessions}
							onDelete={onDelete}
						/>
					))}
				</ul>
			) : (
				<Empty className="border border-dashed border-border py-10">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<span className="iconify lucide--users" aria-hidden="true" />
						</EmptyMedia>
						<EmptyTitle>{m.users_empty()}</EmptyTitle>
						<EmptyDescription>{m.common_empty_filter_hint()}</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
		</section>
	);
}
