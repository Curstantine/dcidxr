import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import { betterAuth } from "better-auth/minimal";
import { admin } from "better-auth/plugins/admin";
import { tanstackStartCookies } from "better-auth/tanstack-start";

import { checkDiscordAccess } from "@/auth/func";
import { ac, isAdminRole, roles } from "@/auth/roles";

import * as schema from "db/schema";

import { db } from "@/db";
import { env } from "@/env";

export const auth = betterAuth({
	rateLimit: {
		enabled: true,
	},
	advanced: {
		ipAddress: {
			ipAddressHeaders: ["cf-connecting-ip"],
		},
	},
	session: {
		cookieCache: {
			enabled: true,
			maxAge: 300,
		},
	},
	database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
	emailAndPassword: {
		enabled: true,
		disableSignUp: true,
	},
	socialProviders: {
		discord: {
			enabled: true,
			clientId: env.DISCORD_ID,
			clientSecret: env.DISCORD_SECRET,
			disableDefaultScope: true,
			scope: ["identify", "guilds.members.read"],
			mapProfileToUser: (profile) => ({
				email: `${profile.username}@discord.auth.invalid`,
				emailVerified: false,
			}),
		},
	},
	hooks: {
		after: createAuthMiddleware(async (ctx) => {
			if (!(ctx.path === "/callback/:id" && ctx.params?.id === "discord")) return;
			const newSession = ctx.context.newSession;
			if (!newSession) return;

			const userId = newSession.user.id;

			const revokeNewSession = async () => {
				deleteSessionCookie(ctx);
				ctx.context.setNewSession(null);

				const createdAtMs = new Date(newSession.user.createdAt).getTime();
				const isNewlyCreatedUser =
					!isAdminRole(newSession.user.role) &&
					Number.isFinite(createdAtMs) &&
					Date.now() - createdAtMs < 60_000;

				if (isNewlyCreatedUser) {
					await ctx.context.internalAdapter.deleteUser(userId);
				} else {
					await ctx.context.internalAdapter.deleteSession(newSession.session.token);
				}
			};

			try {
				const accounts = await ctx.context.internalAdapter.findAccounts(userId);
				const discordAccount = accounts.find((a) => a.providerId === "discord");
				if (!discordAccount) {
					throw new APIError("UNAUTHORIZED", { message: "No linked Discord account" });
				}

				const accessToken =
					discordAccount.accessToken ??
					(
						await auth.api.getAccessToken({
							body: { accountId: discordAccount.id, userId },
						})
					).accessToken;
				if (!accessToken) {
					throw new APIError("UNAUTHORIZED", { message: "No access token" });
				}

				const discordRole = await checkDiscordAccess(accessToken);
				const currentRole = newSession.user.role;

				// Preserve admin role if this Discord user was promoted in-app;
				// otherwise sync their role with their Discord server & env-role membership.
				if (!isAdminRole(currentRole) && currentRole !== discordRole) {
					const updatedUser = await ctx.context.internalAdapter.updateUser(userId, {
						role: discordRole,
					});
					if (updatedUser) {
						await setSessionCookie(ctx, {
							session: newSession.session,
							user: updatedUser,
						});
					}
				}
			} catch (e) {
				try {
					await revokeNewSession();
				} catch (revokeError) {
					console.error("[auth:hooks:after]: Failed to revoke session:", revokeError);
				}

				if (isAPIError(e) && e.status === "FORBIDDEN") {
					throw ctx.redirect("/auth/login?hasAccess=false");
				}

				console.error("[auth:hooks:after]: Discord access check failed:", e);
				const code =
					isAPIError(e) && e.status === "SERVICE_UNAVAILABLE"
						? "discord_unavailable"
						: "discord_auth_failed";
				throw ctx.redirect(`/auth/login?error=${code}`);
			}
		}),
	},
	plugins: [
		admin({ ac, roles, defaultRole: "user", adminRoles: ["admin"] }),
		tanstackStartCookies(),
	],
});
