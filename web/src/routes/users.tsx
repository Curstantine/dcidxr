import { Form } from "@base-ui/react/form";
import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { noop, useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import {
	LucideCopy,
	LucideEye,
	LucideEyeOff,
	LucideGitBranch,
	LucideKeyRound,
	LucideRefreshCw,
	LucideSearch,
	LucideShieldMinus,
	LucideShieldOff,
	LucideShieldPlus,
	LucideTrash2,
	LucideUserPlus,
} from "lucide-react";
import {
	type ChangeEvent,
	type SubmitEvent,
	Suspense,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

import { getSession } from "@/auth/func";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/alert-dialog";
import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/field";
import { Input } from "@/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/components/input-group";
import { Kbd } from "@/components/kbd";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { SiteNav } from "@/components/site-nav";

import {
	createEmailUser,
	createEmailUserInput,
	deleteUser,
	fetchUsersInput,
	resetUserPassword,
	resetUserPasswordInput,
	revokeUserSessions,
	setUserRole,
	usersQueryOptions,
} from "@/queries/users";

import { type UserItem, USER_PROVIDER_ITEMS, type UserProviderFilter } from "@/types/users";

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});
const PASSWORD_CHARSET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";

function generateSecurePassword(length = 16): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let result = "";
	for (const byte of bytes) {
		result += PASSWORD_CHARSET[byte % PASSWORD_CHARSET.length];
	}
	return result;
}

export const Route = createFileRoute("/users")({
	head: () => ({
		meta: [{ title: "Users — Doujin Cafe Indexer" }],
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
	beforeLoad: async () => {
		const session = await getSession();
		if (!session) throw redirect({ to: "/auth/login" });
		if (!session.isAdmin) throw redirect({ to: "/" });

		return { user: session.user, isAdmin: session.isAdmin };
	},
	component: RouteComponent,
});

function RouteComponent() {
	const [createOpen, setCreateOpen] = useState(false);

	return (
		<main className="mx-auto max-w-4xl px-2">
			<a
				href="#users"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring"
			>
				Skip to users
			</a>
			<SiteNav current="users" isAdmin title="Doujin Cafe - User management" />

			<Toolbar onOpenCreate={() => setCreateOpen(true)} />

			<Suspense fallback={<span>Loading...</span>}>
				<UsersList />
			</Suspense>

			<footer className="mt-8 flex justify-end border-t border-border py-4 text-sm">
				<Suspense fallback={null}>
					<FooterSummary />
				</Suspense>

				<div className="flex-1" />
				<a
					href={import.meta.env.VITE_SOURCE_URL}
					target="_blank"
					rel="noopener noreferrer"
					aria-label="Source"
				>
					<LucideGitBranch className="size-4" />
				</a>
			</footer>

			<CreateUserDialog open={createOpen} onClose={() => setCreateOpen(false)} />
		</main>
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

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.key === "k" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				inputRef.current?.focus();
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, []);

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
		<search className="sticky top-18 z-40 bg-background">
			<form
				onSubmit={handleSubmit}
				className="grid h-18 grid-cols-[7rem_1fr_auto] items-center gap-x-2 sm:h-10"
			>
				<Select<UserProviderFilter>
					name="provider"
					items={USER_PROVIDER_ITEMS}
					value={provider}
					onValueChange={(v) => {
						const value = v ?? "all";
						const currentSearch = inputRef.current?.value;
						handleValueChange(currentSearch, value);
					}}
				>
					<SelectTrigger className="w-full" aria-label="Account provider">
						<SelectValue placeholder="Provider" />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{USER_PROVIDER_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>

				<label htmlFor="users-search-input" className="sr-only">
					Search users
				</label>
				<InputGroup className="order-3 col-span-full sm:order-2 sm:col-span-1">
					<InputGroupInput
						id="users-search-input"
						ref={inputRef}
						type="search"
						name="search"
						placeholder="Search by name or email..."
						defaultValue={search}
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						enterKeyHint="search"
						onChange={(e: ChangeEvent<HTMLInputElement>) => {
							queueSearchPreload.maybeExecute(e.target.value);
						}}
						className="appearance-none"
					/>
					<InputGroupAddon align="inline-start">
						<LucideSearch aria-hidden="true" />
					</InputGroupAddon>
					<InputGroupAddon align="inline-end" className="hidden sm:flex">
						<Kbd>ctrl</Kbd>
						<Kbd>k</Kbd>
					</InputGroupAddon>
				</InputGroup>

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

function UserCard({
	user,
	onResetPassword,
	onToggleRole,
	onRevokeSessions,
	onDelete,
}: {
	user: UserItem;
	onResetPassword: () => void;
	onToggleRole: () => void;
	onRevokeSessions: () => void;
	onDelete: () => void;
}) {
	const hasCredential = user.providers.includes("credential");
	const hasDiscord = user.providers.includes("discord");
	const canRevoke = user.isCurrentUser
		? user.activeSessionCount > 1
		: user.activeSessionCount > 0;
	const canDelete = !user.isCurrentUser && !user.isAdmin;

	return (
		<li className="flex flex-col gap-2 border p-2 not-last:border-b-0 first:rounded-t-md last:rounded-b-md">
			<div className="flex flex-wrap items-center gap-1.5">
				<h2 className="font-medium">{user.name}</h2>
				<span className="font-mono text-xs text-muted-foreground">{user.email}</span>

				{user.isAdmin && <Badge variant="default">Admin</Badge>}
				{user.isCurrentUser && <Badge variant="outline">You</Badge>}
				{hasCredential && <Badge variant="secondary">Email</Badge>}
				{hasDiscord && <Badge variant="outline">Discord</Badge>}

				<div className="flex-1" />

				{hasCredential && (
					<Button type="button" size="sm" variant="outline" onClick={onResetPassword}>
						<LucideKeyRound className="size-3" aria-hidden="true" />
						Reset password
					</Button>
				)}
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={user.isCurrentUser}
					onClick={onToggleRole}
				>
					{user.isAdmin ? (
						<>
							<LucideShieldMinus className="size-3" aria-hidden="true" />
							Remove admin
						</>
					) : (
						<>
							<LucideShieldPlus className="size-3" aria-hidden="true" />
							Make admin
						</>
					)}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={!canRevoke}
					onClick={onRevokeSessions}
				>
					<LucideShieldOff className="size-3" aria-hidden="true" />
					{user.isCurrentUser ? "Revoke other sessions" : "Revoke sessions"}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="destructive"
					disabled={!canDelete}
					onClick={onDelete}
				>
					<LucideTrash2 className="size-3" aria-hidden="true" />
					Delete
				</Button>
			</div>

			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
				<span>Created: {DATE_FORMATTER.format(new Date(user.createdAt))}</span>
				<span>Active sessions: {user.activeSessionCount}</span>
			</div>
		</li>
	);
}

type CreateFieldErrors = Partial<
	Record<keyof z.infer<typeof createEmailUserInput>, string[] | undefined>
>;

function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const queryClient = useQueryClient();
	const titleId = useId();
	const [fieldErrors, setFieldErrors] = useState<CreateFieldErrors>({});
	const [showPassword, setShowPassword] = useState(false);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");

	const resetFormState = () => {
		setEmail("");
		setName("");
		setPassword("");
		setShowPassword(false);
		setFieldErrors({});
	};

	const handleClose = () => {
		resetFormState();
		onClose();
	};

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createEmailUserInput>) =>
			createEmailUser({ data: input }),
		onSuccess: async (created, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			const credentials = `Email: ${created.email}\nPassword: ${variables.password}`;
			toast.success(`Created user ${created.email}`, {
				action: {
					label: "Copy credentials",
					onClick: () => {
						navigator.clipboard.writeText(credentials);
						toast.success("Copied credentials to clipboard");
					},
				},
			});
			handleClose();
		},
		onError: (err) => {
			setFieldErrors({
				email: [err instanceof Error ? err.message : "Failed to create user."],
			});
		},
	});

	const handleSubmit = (formValues: Form.Values) => {
		const parsed = createEmailUserInput.safeParse(formValues);
		if (!parsed.success) {
			setFieldErrors(z.flattenError(parsed.error).fieldErrors);
			return;
		}
		setFieldErrors({});
		createMutation.mutate(parsed.data);
	};

	const handleCopyPassword = () => {
		if (!password) return;
		navigator.clipboard.writeText(password);
		toast.success("Copied password to clipboard");
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) handleClose();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle id={titleId}>Create email account</DialogTitle>
					<DialogDescription>Provision a new email and password login.</DialogDescription>
				</DialogHeader>
				<Form
					aria-labelledby={titleId}
					errors={fieldErrors}
					onFormSubmit={handleSubmit}
					className="flex flex-col gap-3"
				>
					<Field name="email">
						<FieldLabel htmlFor="create-user-email">Email</FieldLabel>
						<Input
							id="create-user-email"
							name="email"
							type="email"
							value={email}
							onChange={(e) => setEmail(e.target.value)}
							placeholder="user@example.com"
							autoComplete="off"
							spellCheck={false}
							enterKeyHint="next"
							autoFocus
							required
						/>
						<FieldError />
					</Field>

					<Field name="name">
						<FieldLabel htmlFor="create-user-name">Display name</FieldLabel>
						<Input
							id="create-user-name"
							name="name"
							type="text"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="Optional"
							autoComplete="off"
							enterKeyHint="next"
						/>
						<FieldDescription>
							Optional — defaults to the email prefix if left blank.
						</FieldDescription>
						<FieldError />
					</Field>

					<Field name="password">
						<FieldLabel htmlFor="create-user-password">Password</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id="create-user-password"
								name="password"
								type={showPassword ? "text" : "password"}
								value={password}
								onChange={(e) => setPassword(e.target.value)}
								placeholder="Minimum 8 characters"
								autoComplete="new-password"
								enterKeyHint="done"
								minLength={8}
								required
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-label="Generate password"
									title="Generate password"
									onClick={() => {
										setPassword(generateSecurePassword());
										setShowPassword(true);
									}}
								>
									<LucideRefreshCw />
								</InputGroupButton>
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-label="Copy password"
									title="Copy password"
									disabled={!password}
									onClick={handleCopyPassword}
								>
									<LucideCopy />
								</InputGroupButton>
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-pressed={showPassword}
									aria-label={showPassword ? "Hide password" : "Show password"}
									onClick={() => setShowPassword((prev) => !prev)}
								>
									{showPassword ? <LucideEyeOff /> : <LucideEye />}
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<FieldError />
					</Field>

					<DialogFooter className="mt-1">
						<Button type="button" variant="outline" onClick={handleClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={createMutation.isPending}>
							{createMutation.isPending ? "Creating..." : "Create account"}
						</Button>
					</DialogFooter>
				</Form>
			</DialogContent>
		</Dialog>
	);
}

type ResetFieldErrors = Partial<
	Record<keyof z.infer<typeof resetUserPasswordInput>, string[] | undefined>
>;

function ResetPasswordDialog({ user, onClose }: { user: UserItem | null; onClose: () => void }) {
	const queryClient = useQueryClient();
	const titleId = useId();
	const [fieldErrors, setFieldErrors] = useState<ResetFieldErrors>({});
	const [newPassword, setNewPassword] = useState("");
	const [showPassword, setShowPassword] = useState(false);
	const [revokeSessions, setRevokeSessions] = useState(true);

	const handleClose = () => {
		setNewPassword("");
		setShowPassword(false);
		setRevokeSessions(true);
		setFieldErrors({});
		onClose();
	};

	const resetMutation = useMutation({
		mutationFn: async (input: z.infer<typeof resetUserPasswordInput>) =>
			resetUserPassword({ data: input }),
		onSuccess: async (_res, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.success(`Updated password for ${user?.email ?? "user"}`, {
				action: {
					label: "Copy password",
					onClick: () => {
						navigator.clipboard.writeText(variables.newPassword);
						toast.success("Copied password to clipboard");
					},
				},
			});
			handleClose();
		},
		onError: (err) => {
			setFieldErrors({
				newPassword: [err instanceof Error ? err.message : "Failed to update password."],
			});
		},
	});

	const handleSubmit = (formValues: Form.Values) => {
		if (!user) return;
		const parsed = resetUserPasswordInput.safeParse({
			userId: user.id,
			newPassword: formValues.newPassword,
			revokeSessions,
		});
		if (!parsed.success) {
			setFieldErrors(z.flattenError(parsed.error).fieldErrors);
			return;
		}
		setFieldErrors({});
		resetMutation.mutate(parsed.data);
	};

	return (
		<Dialog
			open={user !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) handleClose();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle id={titleId}>Reset password</DialogTitle>
					{user && (
						<DialogDescription>Set a new password for {user.email}.</DialogDescription>
					)}
				</DialogHeader>
				<Form
					aria-labelledby={titleId}
					errors={fieldErrors}
					onFormSubmit={handleSubmit}
					className="flex flex-col gap-3"
				>
					<Field name="newPassword">
						<FieldLabel htmlFor="reset-user-password">New password</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id="reset-user-password"
								name="newPassword"
								type={showPassword ? "text" : "password"}
								value={newPassword}
								onChange={(e) => setNewPassword(e.target.value)}
								placeholder="Minimum 8 characters"
								autoComplete="new-password"
								enterKeyHint="done"
								minLength={8}
								autoFocus
								required
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-label="Generate password"
									title="Generate password"
									onClick={() => {
										setNewPassword(generateSecurePassword());
										setShowPassword(true);
									}}
								>
									<LucideRefreshCw />
								</InputGroupButton>
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-label="Copy password"
									title="Copy password"
									disabled={!newPassword}
									onClick={() => {
										if (!newPassword) return;
										navigator.clipboard.writeText(newPassword);
										toast.success("Copied password to clipboard");
									}}
								>
									<LucideCopy />
								</InputGroupButton>
								<InputGroupButton
									type="button"
									size="icon-xs"
									aria-pressed={showPassword}
									aria-label={showPassword ? "Hide password" : "Show password"}
									onClick={() => setShowPassword((prev) => !prev)}
								>
									{showPassword ? <LucideEyeOff /> : <LucideEye />}
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<FieldError />
					</Field>

					<div className="flex items-center gap-2">
						<input
							id="reset-revoke-sessions"
							name="revokeSessions"
							type="checkbox"
							checked={revokeSessions}
							onChange={(e) => setRevokeSessions(e.target.checked)}
							className="size-3.5 accent-primary"
						/>
						<label htmlFor="reset-revoke-sessions" className="text-xs text-foreground">
							{user?.isCurrentUser
								? "Revoke other active sessions"
								: "Revoke active sessions"}
						</label>
					</div>

					<DialogFooter className="mt-1">
						<Button type="button" variant="outline" onClick={handleClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={resetMutation.isPending}>
							{resetMutation.isPending ? "Updating..." : "Update password"}
						</Button>
					</DialogFooter>
				</Form>
			</DialogContent>
		</Dialog>
	);
}

function ToggleAdminRoleDialog({ user, onClose }: { user: UserItem | null; onClose: () => void }) {
	const queryClient = useQueryClient();
	const nextRole = user?.isAdmin ? "user" : "admin";

	const roleMutation = useMutation({
		mutationFn: async (input: { userId: string; role: "admin" | "user" }) =>
			setUserRole({ data: input }),
		onSuccess: async (_res, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.success(
				variables.role === "admin"
					? `Granted admin role to ${user?.email ?? "user"}`
					: `Removed admin role from ${user?.email ?? "user"}`,
			);
			onClose();
		},
		onError: (err) => {
			toast.error(err instanceof Error ? err.message : "Failed to update user role.");
		},
	});

	return (
		<AlertDialog
			open={user !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{user?.isAdmin ? "Remove admin role" : "Grant admin role"}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{user?.isAdmin ? (
							<>
								This will revoke admin privileges from{" "}
								<code className="rounded bg-accent px-1 py-0.5 text-foreground">
									{user.email}
								</code>
								. They will no longer be able to access user management.
							</>
						) : (
							<>
								This will grant admin privileges to{" "}
								<code className="rounded bg-accent px-1 py-0.5 text-foreground">
									{user?.email}
								</code>
								, allowing them to manage users and roles.
							</>
						)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={roleMutation.isPending || !user}
						onClick={() =>
							user && roleMutation.mutate({ userId: user.id, role: nextRole })
						}
					>
						{roleMutation.isPending
							? "Updating..."
							: user?.isAdmin
								? "Remove admin"
								: "Make admin"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function RevokeSessionsDialog({ user, onClose }: { user: UserItem | null; onClose: () => void }) {
	const queryClient = useQueryClient();

	const revokeMutation = useMutation({
		mutationFn: async (userId: string) => revokeUserSessions({ data: { userId } }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.success(
				user?.isCurrentUser
					? "Revoked other active sessions"
					: `Revoked active sessions for ${user?.email ?? "user"}`,
			);
			onClose();
		},
		onError: (err) => {
			toast.error(err instanceof Error ? err.message : "Failed to revoke sessions.");
		},
	});

	return (
		<AlertDialog
			open={user !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{user?.isCurrentUser ? "Revoke other sessions" : "Revoke active sessions"}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{user?.isCurrentUser ? (
							<>
								This will sign out all other active sessions for{" "}
								<code className="rounded bg-accent px-1 py-0.5 text-foreground">
									{user.email}
								</code>
								, keeping your current session signed in.
							</>
						) : (
							<>
								This will immediately sign out all active sessions for{" "}
								<code className="rounded bg-accent px-1 py-0.5 text-foreground">
									{user?.email}
								</code>
								.
							</>
						)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={revokeMutation.isPending || !user}
						onClick={() => user && revokeMutation.mutate(user.id)}
					>
						{revokeMutation.isPending ? "Revoking..." : "Revoke sessions"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function DeleteUserDialog({ user, onClose }: { user: UserItem | null; onClose: () => void }) {
	const queryClient = useQueryClient();

	const deleteMutation = useMutation({
		mutationFn: async (userId: string) => deleteUser({ data: { userId } }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.success(`Deleted user ${user?.email ?? ""}`);
			onClose();
		},
		onError: (err) => {
			toast.error(err instanceof Error ? err.message : "Failed to delete user.");
		},
	});

	return (
		<AlertDialog
			open={user !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete user</AlertDialogTitle>
					<AlertDialogDescription>
						Permanently delete{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{user?.email}
						</code>{" "}
						along with all linked accounts and sessions? This action cannot be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={deleteMutation.isPending || !user}
						onClick={() => user && deleteMutation.mutate(user.id)}
					>
						{deleteMutation.isPending ? "Deleting..." : "Delete user"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
