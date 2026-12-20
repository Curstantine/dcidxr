import { Form } from "@base-ui/react/form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import * as z from "zod/mini";

import { Button } from "@/components/button";
import { Checkbox } from "@/components/checkbox";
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

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type CreateFieldErrors = Partial<
	Record<keyof z.infer<typeof createEmailUserInput>, string[] | undefined>
>;

export function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const queryClient = useQueryClient();
	const titleId = useId();
	const emailId = useId();
	const nameId = useId();
	const passwordId = useId();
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

	const isDirty = email.length > 0 || name.length > 0 || password.length > 0;

	return (
		<Dialog
			open={open}
			preventDismiss={isDirty}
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
						<FieldLabel htmlFor={emailId}>Email</FieldLabel>
						<Input
							id={emailId}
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
						<FieldLabel htmlFor={nameId}>Display name</FieldLabel>
						<Input
							id={nameId}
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
						<FieldLabel htmlFor={passwordId}>Password</FieldLabel>
						<PasswordInput
							id={passwordId}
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
						<Button
							type="button"
							variant="outline"
							disabled={createMutation.isPending}
							onClick={handleClose}
						>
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
	const newPasswordId = useId();
	const revokeSessionsId = useId();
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

	const isDirty = newPassword.length > 0 || !revokeSessions;

	return (
		<Dialog
			open={user !== null}
			preventDismiss={isDirty}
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
						<FieldLabel htmlFor={newPasswordId}>New password</FieldLabel>
						<PasswordInput
							id={newPasswordId}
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

					<Field orientation="horizontal">
						<Checkbox
							id={revokeSessionsId}
							name="revokeSessions"
							checked={revokeSessions}
							onCheckedChange={(checked) => setRevokeSessions(checked)}
						/>
						<FieldLabel htmlFor={revokeSessionsId} className="cursor-pointer">
							{user?.isCurrentUser
								? "Revoke other active sessions"
								: "Revoke active sessions"}
						</FieldLabel>
					</Field>

					<DialogFooter className="mt-1">
						<Button
							type="button"
							variant="outline"
							disabled={resetMutation.isPending}
							onClick={handleClose}
						>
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
	const nextRole = user?.isAdmin ? "user" : "admin";

	const roleMutation = useConfirmActionMutation({
		mutationFn: async (input: { userId: string; role: "admin" | "user" }) =>
			setUserRole({ data: input }),
		invalidateKeys: [["users"]],
		successMessage: (variables) =>
			variables.role === "admin"
				? `Granted admin role to ${user?.email ?? "user"}`
				: `Removed admin role from ${user?.email ?? "user"}`,
		errorMessage: "Failed to update user role.",
		onClose,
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
						<code className="bg-accent px-1 py-0.5 text-foreground">{user.email}</code>.
						They will no longer be able to access user management.
					</>
				) : (
					<>
						This will grant admin privileges to{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">{user?.email}</code>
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
	const revokeMutation = useConfirmActionMutation({
		mutationFn: async (userId: string) => revokeUserSessions({ data: { userId } }),
		invalidateKeys: [["users"]],
		successMessage: () =>
			user?.isCurrentUser
				? "Revoked other active sessions"
				: `Revoked active sessions for ${user?.email ?? "user"}`,
		errorMessage: "Failed to revoke sessions.",
		onClose,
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
						<code className="bg-accent px-1 py-0.5 text-foreground">{user.email}</code>,
						keeping your current session signed in.
					</>
				) : (
					<>
						This will immediately sign out all active sessions for{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">{user?.email}</code>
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
	const deleteMutation = useConfirmActionMutation({
		mutationFn: async (userId: string) => deleteUser({ data: { userId } }),
		invalidateKeys: [["users"]],
		successMessage: () => `Deleted user ${user?.email ?? ""}`,
		errorMessage: "Failed to delete user.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={user !== null}
			onClose={onClose}
			title="Delete user"
			description={
				<>
					Permanently delete{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">{user?.email}</code>{" "}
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
