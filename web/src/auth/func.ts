import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import { APIError } from "better-auth/api";

import { isAdminRole } from "@/auth/roles";

import { auth } from "@/auth";
import { getOrLoadRequestSession } from "@/db";
import { env } from "@/env";

export { isAdminRole };

export const getSession = createServerFn({ method: "GET" }).handler(async () => {
	const headers = getRequestHeaders();
	const session = await getOrLoadRequestSession(() => auth.api.getSession({ headers }));
	if (!session) return null;

	return { ...session, isAdmin: isAdminRole(session.user.role) };
});

export const sessionQueryOptions = () =>
	queryOptions({
		queryKey: ["session"],
		queryFn: () => getSession(),
		staleTime: 60_000,
	});

export async function requireSession({ context }: { context: { queryClient: QueryClient } }) {
	const session = await context.queryClient.ensureQueryData(sessionQueryOptions());
	if (!session) throw redirect({ to: "/auth/login" });

	return { user: session.user, isAdmin: session.isAdmin };
}

export async function requireAdmin(opts: { context: { queryClient: QueryClient } }) {
	const { user, isAdmin } = await requireSession(opts);
	if (!isAdmin) throw redirect({ to: "/" });

	return { user, isAdmin };
}

export const ensureSessionUtil = createServerOnlyFn(async () => {
	const headers = getRequestHeaders();
	const session = await getOrLoadRequestSession(() => auth.api.getSession({ headers }));

	if (!session) {
		setResponseStatus(401);
		throw new Error("Unauthorized");
	}

	return { headers, session };
});

export const ensureAdminSessionUtil = createServerOnlyFn(async () => {
	const headers = getRequestHeaders();
	const session = await auth.api.getSession({
		headers,
		query: { disableCookieCache: true },
	});

	if (!session) {
		setResponseStatus(401);
		throw new Error("Unauthorized");
	}

	if (!isAdminRole(session.user.role)) {
		setResponseStatus(403);
		throw new Error("Forbidden");
	}

	return { headers, session };
});

type DiscordGuildMember = {
	roles: string[];
};

export const checkDiscordAccess = createServerOnlyFn(async (token: string) => {
	let res: Response;
	try {
		res = await fetch(
			`https://discord.com/api/users/@me/guilds/${env.DISCORD_GUILD_ID}/member`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
	} catch (e) {
		console.error("[checkDiscordAccess]: network error:", e);
		throw new APIError("SERVICE_UNAVAILABLE", {
			message: "Unable to verify Discord access right now. Please try again.",
		});
	}

	if (res.status === 401 || res.status === 403 || res.status === 404) {
		throw new APIError("FORBIDDEN", {
			message: "You must be a member of the required server.",
		});
	}

	if (!res.ok) {
		console.error("[checkDiscordAccess]: HTTP status:", res.status);
		throw new APIError("SERVICE_UNAVAILABLE", {
			message: "Unable to verify Discord access right now. Please try again.",
		});
	}

	const member: DiscordGuildMember = await res.json();

	if (
		!Array.isArray(member.roles) ||
		!member.roles.some((r: string) => env.DISCORD_ROLE_IDS.includes(r))
	) {
		throw new APIError("FORBIDDEN", {
			message: "You don't have the required role.",
		});
	}
});
