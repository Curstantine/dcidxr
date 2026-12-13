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
	isAdmin: boolean;
	isCurrentUser: boolean;
};
