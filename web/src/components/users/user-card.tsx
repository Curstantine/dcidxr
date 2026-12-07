import {
	LucideKeyRound,
	LucideMail,
	LucideShieldMinus,
	LucideShieldOff,
	LucideShieldPlus,
	LucideTrash2,
} from "lucide-react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { ResultListItem } from "@/components/results-list";

import { formatMediumDate } from "@/utils/date";

import type { UserItem } from "@/types/users";

type UserCardProps = {
	user: UserItem;
	deferred?: boolean;
	onResetPassword: (user: UserItem) => void;
	onToggleRole: (user: UserItem) => void;
	onRevokeSessions: (user: UserItem) => void;
	onDelete: (user: UserItem) => void;
};

export function UserCard({
	user,
	deferred,
	onResetPassword,
	onToggleRole,
	onRevokeSessions,
	onDelete,
}: UserCardProps) {
	const hasCredential = user.providers.includes("credential");
	const hasDiscord = user.providers.includes("discord");
	const canRevoke = user.isCurrentUser
		? user.activeSessionCount > 1
		: user.activeSessionCount > 0;
	const canDelete = !user.isCurrentUser && !user.isAdmin;

	return (
		<ResultListItem deferred={deferred} className="gap-2">
			<div className="flex flex-wrap items-center gap-1.5">
				<h2 className="font-medium">{user.name}</h2>
				<span className="font-mono text-xs text-muted-foreground">{user.email}</span>

				{user.isAdmin && <Badge variant="default">Admin</Badge>}
				{user.isCurrentUser && <Badge variant="outline">You</Badge>}
				{hasCredential && (
					<span
						role="img"
						title="Email"
						aria-label="Email account"
						className="inline-flex items-center text-muted-foreground"
					>
						<LucideMail aria-hidden="true" className="size-3.5" />
					</span>
				)}
				{hasDiscord && (
					<span
						role="img"
						title="Discord"
						aria-label="Discord account"
						className="inline-flex items-center text-discord"
					>
						<span aria-hidden="true" className="iconify size-4 bxl--discord-alt" />
					</span>
				)}

				<div className="flex-1" />

				<div className="flex shrink-0 flex-wrap items-center gap-1">
					{hasCredential && (
						<Button
							type="button"
							size="icon-sm"
							variant="outline"
							aria-label={`Reset password for ${user.name}`}
							title="Reset password"
							onClick={() => onResetPassword(user)}
						>
							<LucideKeyRound aria-hidden="true" />
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={user.isCurrentUser}
						onClick={() => onToggleRole(user)}
					>
						{user.isAdmin ? (
							<>
								<LucideShieldMinus aria-hidden="true" />
								Remove admin
							</>
						) : (
							<>
								<LucideShieldPlus aria-hidden="true" />
								Make admin
							</>
						)}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={!canRevoke}
						onClick={() => onRevokeSessions(user)}
					>
						<LucideShieldOff aria-hidden="true" />
						{user.isCurrentUser ? "Revoke other sessions" : "Revoke sessions"}
					</Button>
					<Button
						type="button"
						size="icon-sm"
						variant="destructive"
						disabled={!canDelete}
						aria-label={`Delete ${user.name}`}
						title="Delete"
						onClick={() => onDelete(user)}
					>
						<LucideTrash2 aria-hidden="true" />
					</Button>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
				<span>Created: {formatMediumDate(user.createdAt)}</span>
				<span>Active sessions: {user.activeSessionCount}</span>
			</div>
		</ResultListItem>
	);
}
