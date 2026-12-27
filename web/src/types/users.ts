import type { AppRole } from "@/auth/roles";

export type UserProviderFilter = "all" | "credential" | "discord";

export type UserItem = {
	id: string;
	name: string;
	email: string;
	emailVerified: boolean;
	createdAt: Date;
	updatedAt: Date;
	providers: string[];
	activeSessionCount: number;
	role: AppRole;
	isAdmin: boolean;
	isCurrentUser: boolean;
};
