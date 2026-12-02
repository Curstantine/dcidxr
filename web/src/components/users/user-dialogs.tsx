import { Form } from "@base-ui/react/form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import * as z from "zod/mini";

import { Button } from "@/components/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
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
import { PasswordInput } from "@/components/password-input";
import { toast } from "@/components/toast";

import {
	createEmailUser,
	createEmailUserInput,
	deleteUser,
	resetUserPassword,
	resetUserPasswordInput,
	revokeUserSessions,
	setUserRole,
} from "@/queries/users";

import { copyToClipboard } from "@/utils/clipboard";

import type { UserItem } from "@/types/users";

type CreateFieldErrors = Partial<
	Record<keyof z.infer<typeof createEmailUserInput>, string[] | undefined>
>;

export function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const queryClient = useQueryClient();
	const titleId = useId();
	const [fieldErrors, setFieldErrors] = useState<CreateFieldErrors>({});
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");

	const handleClose = () => {
		setEmail("");
		setName("");
		setPassword("");
		setFieldErrors({});
		onClose();
	};

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createEmailUserInput>) =>
			createEmailUser({ data: input }),
		onSuccess: async (created, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			const credentials = `Email: ${created.email}\nPassword: ${variables.password}`;
			toast.add({
				type: "success",
				title: `Created user ${created.email}`,
				actionProps: {
					children: "Copy credentials",
					onClick: () => {
						void copyToClipboard(credentials, "Copied credentials to clipboard");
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
						<PasswordInput
							id="create-user-password"
							name="password"
							value={password}
							onValueChange={setPassword}
							placeholder="Minimum 8 characters"
							autoComplete="new-password"
							enterKeyHint="done"
							minLength={8}
							allowGenerate
							allowCopy
							required
						/>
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

export function ResetPasswordDialog({
	user,
	onClose,
}: {
	user: UserItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const titleId = useId();
	const [fieldErrors, setFieldErrors] = useState<ResetFieldErrors>({});
	const [newPassword, setNewPassword] = useState("");
	const [revokeSessions, setRevokeSessions] = useState(true);

	const handleClose = () => {
		setNewPassword("");
		setRevokeSessions(true);
		setFieldErrors({});
		onClose();
	};

	const resetMutation = useMutation({
		mutationFn: async (input: z.infer<typeof resetUserPasswordInput>) =>
			resetUserPassword({ data: input }),
		onSuccess: async (_res, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.add({
				type: "success",
				title: `Updated password for ${user?.email ?? "user"}`,
				actionProps: {
					children: "Copy password",
					onClick: () => {
						void copyToClipboard(variables.newPassword, "Copied password to clipboard");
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
						<PasswordInput
							id="reset-user-password"
							name="newPassword"
							value={newPassword}
							onValueChange={setNewPassword}
							placeholder="Minimum 8 characters"
							autoComplete="new-password"
							enterKeyHint="done"
							minLength={8}
							allowGenerate
							allowCopy
							autoFocus
							required
						/>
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

export function ToggleAdminRoleDialog({
	user,
	onClose,
}: {
	user: UserItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const nextRole = user?.isAdmin ? "user" : "admin";

	const roleMutation = useMutation({
		mutationFn: async (input: { userId: string; role: "admin" | "user" }) =>
			setUserRole({ data: input }),
		onSuccess: async (_res, variables) => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.add({
				type: "success",
				title:
					variables.role === "admin"
						? `Granted admin role to ${user?.email ?? "user"}`
						: `Removed admin role from ${user?.email ?? "user"}`,
			});
			onClose();
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to update user role.",
			});
		},
	});

	return (
		<ConfirmActionDialog
			open={user !== null}
			onClose={onClose}
			title={user?.isAdmin ? "Remove admin role" : "Grant admin role"}
			description={
				user?.isAdmin ? (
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
				)
			}
			confirmLabel={user?.isAdmin ? "Remove admin" : "Make admin"}
			pendingLabel="Updating..."
			isPending={roleMutation.isPending}
			disabled={!user}
			onConfirm={() => user && roleMutation.mutate({ userId: user.id, role: nextRole })}
		/>
	);
}

export function RevokeSessionsDialog({
	user,
	onClose,
}: {
	user: UserItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	const revokeMutation = useMutation({
		mutationFn: async (userId: string) => revokeUserSessions({ data: { userId } }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.add({
				type: "success",
				title: user?.isCurrentUser
					? "Revoked other active sessions"
					: `Revoked active sessions for ${user?.email ?? "user"}`,
			});
			onClose();
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to revoke sessions.",
			});
		},
	});

	return (
		<ConfirmActionDialog
			open={user !== null}
			onClose={onClose}
			title={user?.isCurrentUser ? "Revoke other sessions" : "Revoke active sessions"}
			description={
				user?.isCurrentUser ? (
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
				)
			}
			confirmLabel="Revoke sessions"
			pendingLabel="Revoking..."
			isPending={revokeMutation.isPending}
			disabled={!user}
			onConfirm={() => user && revokeMutation.mutate(user.id)}
		/>
	);
}

export function DeleteUserDialog({
	user,
	onClose,
}: {
	user: UserItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	const deleteMutation = useMutation({
		mutationFn: async (userId: string) => deleteUser({ data: { userId } }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["users"] });
			toast.add({ type: "success", title: `Deleted user ${user?.email ?? ""}` });
			onClose();
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to delete user.",
			});
		},
	});

	return (
		<ConfirmActionDialog
			open={user !== null}
			onClose={onClose}
			title="Delete user"
			description={
				<>
					Permanently delete{" "}
					<code className="rounded bg-accent px-1 py-0.5 text-foreground">
						{user?.email}
					</code>{" "}
					along with all linked accounts and sessions? This action cannot be undone.
				</>
			}
			confirmLabel="Delete user"
			pendingLabel="Deleting..."
			isPending={deleteMutation.isPending}
			variant="destructive"
			disabled={!user}
			onConfirm={() => user && deleteMutation.mutate(user.id)}
		/>
	);
}
