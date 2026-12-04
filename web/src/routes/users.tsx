import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { LucideUserPlus } from "lucide-react";
import { type SubmitEvent, Suspense, useRef, useState } from "react";

import { requireAdmin } from "@/auth/func";

import { Button } from "@/components/button";
import { FilterSelect } from "@/components/filter-select";
import { PageShell } from "@/components/page-shell";
import { SearchInput } from "@/components/search-input";
import { UserCard } from "@/components/users/user-card";
import {
	CreateUserDialog,
	DeleteUserDialog,
	ResetPasswordDialog,
	RevokeSessionsDialog,
	ToggleAdminRoleDialog,
} from "@/components/users/user-dialogs";

import { fetchUsersInput, usersQueryOptions } from "@/queries/users";

import { USER_PROVIDER_ITEMS } from "@/utils/grammar";

import type { UserItem, UserProviderFilter } from "@/types/users";

export const Route = createFileRoute("/users")({
	head: () => ({
		meta: [{ title: "Users | Doujin Cafe Indexer" }],
	}),
	validateSearch: fetchUsersInput,
	loaderDeps: ({ search }) => ({
		search: search.search,
		provider: search.provider,
	}),
	loader: async ({ context, deps }) => {
		return context.queryClient
			.query(
				usersQueryOptions({
					search: deps.search,
					provider: deps.provider,
				}),
			)
			.catch(noop);
	},
	beforeLoad: () => requireAdmin(),
	component: RouteComponent,
});

function RouteComponent() {
	const [createOpen, setCreateOpen] = useState(false);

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

			<Suspense fallback={<span>Loading...</span>}>
				<UsersList />
			</Suspense>

			<CreateUserDialog open={createOpen} onClose={() => setCreateOpen(false)} />
		</PageShell>
	);
}

function FooterSummary() {
	const { search, provider } = Route.useSearch({
		select: ({ search, provider }) => ({ search, provider }),
	});
	const { data } = useSuspenseQuery(usersQueryOptions({ search, provider }));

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
	const router = useRouter();
	const { search, provider } = Route.useSearch({
		select: ({ search, provider }) => ({ search, provider }),
	});

	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to: "/users",
				search: {
					search: searchValue || undefined,
					provider,
				},
			}),
		{ wait: 350, key: "HandleUsersSearchChange" },
	);

	const handleValueChange = async (
		searchValue: string | undefined,
		currentProvider: UserProviderFilter,
	) => {
		await queueSearchPreload.flush();
		router.navigate({
			to: "/users",
			search: {
				search: searchValue || undefined,
				provider: currentProvider,
			},
		});
	};

	const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		await handleValueChange(inputRef.current?.value, provider);
	};

	return (
		<search className="sticky top-18 z-40 bg-background pt-1">
			<form
				onSubmit={handleSubmit}
				className="grid grid-cols-[7rem_1fr_auto] items-center gap-1"
			>
				<FilterSelect<UserProviderFilter>
					name="provider"
					items={USER_PROVIDER_ITEMS}
					value={provider}
					ariaLabel="Account provider"
					placeholder="Provider"
					triggerClassName="order-1"
					onValueChange={(value) => {
						handleValueChange(inputRef.current?.value, value);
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

				<button type="submit" className="sr-only">
					Search
				</button>
			</form>
		</search>
	);
}

function UsersList() {
	const { search, provider } = Route.useSearch({
		select: ({ search, provider }) => ({ search, provider }),
	});
	const { data } = useSuspenseQuery(usersQueryOptions({ search, provider }));

	const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
	const [roleTarget, setRoleTarget] = useState<UserItem | null>(null);
	const [revokeTarget, setRevokeTarget] = useState<UserItem | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<UserItem | null>(null);

	return (
		<section id="users" tabIndex={-1} className="mt-2 flex flex-col gap-2">
			{data.users.length > 0 ? (
				<ul>
					{data.users.map((user) => (
						<UserCard
							key={user.id}
							user={user}
							onResetPassword={() => setResetTarget(user)}
							onToggleRole={() => setRoleTarget(user)}
							onRevokeSessions={() => setRevokeTarget(user)}
							onDelete={() => setDeleteTarget(user)}
						/>
					))}
				</ul>
			) : (
				<div className="flex justify-center py-6">
					<span className="text-sm text-muted-foreground">No users found</span>
				</div>
			)}

			<ResetPasswordDialog user={resetTarget} onClose={() => setResetTarget(null)} />
			<ToggleAdminRoleDialog user={roleTarget} onClose={() => setRoleTarget(null)} />
			<RevokeSessionsDialog user={revokeTarget} onClose={() => setRevokeTarget(null)} />
			<DeleteUserDialog user={deleteTarget} onClose={() => setDeleteTarget(null)} />
		</section>
	);
}
