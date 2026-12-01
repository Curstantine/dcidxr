export type UserProviderFilter = "all" | "credential" | "discord";

export const USER_PROVIDER_ITEMS: readonly {
	value: UserProviderFilter;
	label: string;
}[] = [
	{ value: "all", label: "All users" },
	{ value: "credential", label: "Email" },
	{ value: "discord", label: "Discord" },
];

export type AdminUserItem = {
	id: string;
	name: string;
	email: string;
	emailVerified: boolean;
	createdAt: Date;
	providers: string[];
	activeSessionCount: number;
	isAdmin: boolean;
	isCurrentUser: boolean;
};
