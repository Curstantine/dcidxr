import { noop, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { LucideUserPlus } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { requireAdmin } from "@/auth/func";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { SearchBar } from "@/components/search-bar";
import { SearchInput } from "@/components/search-input";
import { UserCard } from "@/components/users/user-card";

import { usersQueryOptions, usersSearchInput } from "@/queries/users";

import { USER_PROVIDER_ITEMS } from "@/utils/grammar";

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
const ToggleAdminRoleDialog = lazy(() =>
	import("@/components/users/user-dialogs").then((m) => ({
		default: m.ToggleAdminRoleDialog,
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
		meta: [{ title: "Users | Doujin Cafe Indexer" }],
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
			title="Doujin Cafe - Users"
			skipTo="#users"
			skipLabel="Skip to users"
			footer={
				<Suspense fallback={null}>
					<FooterSummary />
				</Suspense>
			}
		>
			<Toolbar onOpenCreate={() => setCreateOpen(true)} />

			<Suspense
				fallback={
					<div
						role="status"
						aria-live="polite"
						className="py-8 text-center text-sm text-muted-foreground"
					>
						Loading...
					</div>
				}
			>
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
					<ToggleAdminRoleDialog user={roleTarget} onClose={() => setRoleTarget(null)} />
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
			<h2 className="text-foreground">Summary</h2>
			<span className="text-xs text-muted-foreground">Total users: {data.summary.total}</span>
			<span className="text-xs text-muted-foreground">
				Email accounts: {data.summary.emailCount}
			</span>
			<span className="text-xs text-muted-foreground">
				Discord accounts: {data.summary.discordCount}
			</span>
			<span className="text-xs text-muted-foreground">
				Active sessions: {data.summary.activeSessions}
			</span>
		</section>
	);
}

function Toolbar({ onOpenCreate }: { onOpenCreate: () => void }) {
	const { search, provider } = Route.useSearch({
		select: ({ search, provider }) => ({ search, provider }),
	});

	const { inputRef, queueSearchPreload, navigateWithSearch, handleSubmit } = useSearchNavigation({
		to: "/users",
		debouncerKey: "HandleUsersSearchChange",
		buildPreloadSearch: (searchValue) => ({
			search: searchValue || undefined,
			provider,
		}),
		buildNavigateSearch: (searchValue) => ({
			search: searchValue || undefined,
			provider,
		}),
	});

	return (
		<SearchBar onSubmit={handleSubmit} className="grid-cols-[7rem_1fr_auto] items-center gap-1">
			<FilterSelect<UserProviderFilter>
				name="provider"
				items={USER_PROVIDER_ITEMS}
				value={provider}
				ariaLabel="Account provider"
				placeholder="Provider"
				triggerClassName="order-1"
				onValueChange={(value) => {
					navigateWithSearch(inputRef.current?.value, {
						search: inputRef.current?.value || undefined,
						provider: value,
					});
				}}
			/>

			<SearchInput
				id="users-search-input"
				label="Search users"
				inputRef={inputRef}
				placeholder="Search by name or email..."
				defaultValue={search}
				className="order-last col-span-full sm:order-2 sm:col-span-1"
				onChange={(value) => queueSearchPreload.maybeExecute(value)}
			/>

			<Button
				type="button"
				size="default"
				onClick={onOpenCreate}
				className="order-2 justify-self-end sm:order-3"
			>
				<LucideUserPlus className="size-3.5" aria-hidden="true" />
				Create user
			</Button>
		</SearchBar>
	);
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
	const { search, provider } = Route.useSearch({
		select: ({ search, provider }) => ({ search, provider }),
	});
	const { data } = useSuspenseQuery(usersQueryOptions());
	const normalizedSearch = search?.toLowerCase() ?? "";
	const filteredUsers = data.users.filter((user) => {
		const matchesProvider = provider === "all" || user.providers.includes(provider);
		const matchesSearch =
			normalizedSearch.length === 0 ||
			user.name.toLowerCase().includes(normalizedSearch) ||
			user.email.toLowerCase().includes(normalizedSearch);
		return matchesProvider && matchesSearch;
	});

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
				<div className="flex justify-center py-6">
					<span className="text-sm text-muted-foreground">No users found</span>
				</div>
			)}
		</section>
	);
}
