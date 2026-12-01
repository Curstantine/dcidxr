import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import { APIError } from "better-auth/api";

import { auth } from "@/auth";
import { db } from "@/db";
import { env } from "@/env";

export const isAdminUser = createServerOnlyFn(
	async (userId: string, email: string): Promise<boolean> => {
		if (!env.ADMIN_USERS.includes(email.trim().toLowerCase())) return false;

		const credentialAccount = await db.query.account.findFirst({
			columns: { id: true },
			where: { userId, providerId: "credential" },
		});

		return credentialAccount !== undefined;
	},
);

export const getSession = createServerFn({ method: "GET" }).handler(async () => {
	const headers = getRequestHeaders();
	const session = await auth.api.getSession({ headers });
	if (!session) return null;

	const isAdmin = await isAdminUser(session.user.id, session.user.email);

	return { ...session, isAdmin };
});

export const ensureSessionUtil = createServerOnlyFn(async () => {
	const headers = getRequestHeaders();
	const session = await auth.api.getSession({ headers });

	if (!session) {
		setResponseStatus(401);
		throw new Error("Unauthorized");
	}

	return { headers, session };
});

export const ensureAdminSessionUtil = createServerOnlyFn(async () => {
	const { headers, session } = await ensureSessionUtil();
	const isAdmin = await isAdminUser(session.user.id, session.user.email);

	if (!isAdmin) {
		setResponseStatus(403);
		throw new Error("Forbidden");
	}

	return { headers, session };
});

type DiscordGuildMember = {
	roles: string[];
};

export const checkDiscordAccess = createServerOnlyFn(async (token: string) => {
	const res = await fetch(
		`https://discord.com/api/users/@me/guilds/${env.DISCORD_GUILD_ID}/member`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);

	if (!res.ok) {
		throw new APIError("FORBIDDEN", {
			message: "You must be a member of the required server.",
		});
	}

	const member: DiscordGuildMember = await res.json();

	if (!member.roles.some((role: string) => env.DISCORD_ROLE_IDS.includes(role))) {
		throw new APIError("FORBIDDEN", {
			message: "You don't have the required role.",
		});
	}
});
