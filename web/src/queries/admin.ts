import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq, ne } from "drizzle-orm";
import * as z from "zod/mini";

import { isAdminUser } from "@/auth/func";

import { session } from "@/db/schema";

import { adminAuthMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { AdminUserItem } from "@/types/admin";

import { auth } from "@/auth";
import { db } from "@/db";
import { env } from "@/env";

export const fetchAdminUsersInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	provider: z._default(z.optional(z.enum(["all", "credential", "discord"])), "all"),
});

export const fetchAdminUsers = createServerFn({ method: "GET" })
	.validator(fetchAdminUsersInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { search, provider } }) => {
		const now = new Date();
		const normalizedSearch = search?.toLowerCase() ?? "";

		const rows = await db.query.user.findMany({
			columns: {
				id: true,
				name: true,
				email: true,
				emailVerified: true,
				createdAt: true,
			},
			with: {
				accounts: {
					columns: { providerId: true },
				},
				sessions: {
					columns: { id: true, expiresAt: true },
				},
			},
			orderBy: { createdAt: "desc" },
		});

		let emailCount = 0;
		let discordCount = 0;
		let activeSessions = 0;

		const mapped: AdminUserItem[] = [];

		for (const row of rows) {
			const providers = Array.from(new Set(row.accounts.map((a) => a.providerId)));
			const activeSessionCount = row.sessions.filter((s) => s.expiresAt > now).length;

			if (providers.includes("credential")) emailCount += 1;
			if (providers.includes("discord")) discordCount += 1;
			activeSessions += activeSessionCount;

			const matchesProvider = provider === "all" || providers.includes(provider);
			const matchesSearch =
				normalizedSearch.length === 0 ||
				row.name.toLowerCase().includes(normalizedSearch) ||
				row.email.toLowerCase().includes(normalizedSearch);

			if (!matchesProvider || !matchesSearch) continue;

			mapped.push({
				id: row.id,
				name: row.name,
				email: row.email,
				emailVerified: row.emailVerified,
				createdAt: row.createdAt,
				providers,
				activeSessionCount,
				isAdmin:
					env.ADMIN_USERS.includes(row.email.toLowerCase()) &&
					providers.includes("credential"),
				isCurrentUser: row.id === context.auth.session.user.id,
			});
		}

		return {
			users: mapped,
			summary: {
				total: rows.length,
				emailCount,
				discordCount,
				activeSessions,
			},
		};
	});

export type FetchAdminUsersShape = Awaited<ReturnType<typeof fetchAdminUsers>>;

export const adminUsersQueryOptions = ({
	search,
	provider,
}: z.input<typeof fetchAdminUsersInput>) =>
	queryOptions({
		queryKey: ["adminUsers", search, provider],
		queryFn: () =>
			fetchAdminUsers({
				data: {
					search,
					provider,
				},
			}),
	});

export const createEmailUserInput = z.object({
	email: z.pipe(z.string().check(z.trim()), z.email("Enter a valid email address")),
	password: z
		.string()
		.check(z.minLength(8, "Password must be at least 8 characters"))
		.check(z.maxLength(128, "Password must be at most 128 characters")),
	name: z.optional(
		z.string().check(z.trim(), z.maxLength(100, "Name must be at most 100 characters")),
	),
});

export const createEmailUser = createServerFn({ method: "POST" })
	.validator(createEmailUserInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data }) => {
		const email = data.email.toLowerCase();
		const name = data.name && data.name.length > 0 ? data.name : email.split("@")[0];

		const ctx = await auth.$context;
		const existing = await ctx.internalAdapter.findUserByEmail(email);
		if (existing?.user) {
			setResponseStatus(409);
			throw new Error("A user with this email already exists.");
		}

		const hashedPassword = await ctx.password.hash(data.password);
		const createdUser = await ctx.internalAdapter.createUser(
			{
				email,
				name,
				emailVerified: false,
			},
			{ method: "email-password" },
		);

		try {
			await ctx.internalAdapter.linkAccount({
				userId: createdUser.id,
				providerId: "credential",
				accountId: createdUser.id,
				password: hashedPassword,
			});
		} catch (error) {
			await ctx.internalAdapter.deleteUser(createdUser.id);
			throw error;
		}

		return {
			id: createdUser.id,
			email: createdUser.email,
			name: createdUser.name,
		};
	});

export const resetUserPasswordInput = z.object({
	userId: z.string().check(z.minLength(1, "User ID is required")),
	newPassword: z
		.string()
		.check(z.minLength(8, "Password must be at least 8 characters"))
		.check(z.maxLength(128, "Password must be at most 128 characters")),
	revokeSessions: z._default(z.optional(z.boolean()), true),
});

export const resetUserPassword = createServerFn({ method: "POST" })
	.validator(resetUserPasswordInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const ctx = await auth.$context;
		const cred = await ctx.internalAdapter.findCredentialAccount(data.userId);
		if (!cred) {
			setResponseStatus(400);
			throw new Error("This user does not have an email/password account.");
		}

		const hashedPassword = await ctx.password.hash(data.newPassword);
		await ctx.internalAdapter.updatePassword(data.userId, hashedPassword);

		if (data.revokeSessions) {
			if (data.userId === context.auth.session.user.id) {
				await db
					.delete(session)
					.where(
						and(
							eq(session.userId, data.userId),
							ne(session.id, context.auth.session.session.id),
						),
					);
			} else {
				await ctx.internalAdapter.deleteUserSessions(data.userId);
			}
		}

		return { ok: true };
	});

export const revokeUserSessionsInput = z.object({
	userId: z.string().check(z.minLength(1, "User ID is required")),
});

export const revokeUserSessions = createServerFn({ method: "POST" })
	.validator(revokeUserSessionsInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		if (data.userId === context.auth.session.user.id) {
			await db
				.delete(session)
				.where(
					and(
						eq(session.userId, data.userId),
						ne(session.id, context.auth.session.session.id),
					),
				);
		} else {
			const ctx = await auth.$context;
			await ctx.internalAdapter.deleteUserSessions(data.userId);
		}

		return { ok: true };
	});

export const deleteAdminUserInput = z.object({
	userId: z.string().check(z.minLength(1, "User ID is required")),
});

export const deleteAdminUser = createServerFn({ method: "POST" })
	.validator(deleteAdminUserInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		if (data.userId === context.auth.session.user.id) {
			setResponseStatus(400);
			throw new Error("You cannot delete your own account.");
		}

		const ctx = await auth.$context;
		const target = await ctx.internalAdapter.findUserById(data.userId);
		if (!target) {
			setResponseStatus(404);
			throw new Error("User not found.");
		}

		if (await isAdminUser(target.id, target.email)) {
			setResponseStatus(400);
			throw new Error(
				"Configured admin accounts cannot be deleted from the UI. Remove them from ADMIN_USERS first.",
			);
		}

		await ctx.internalAdapter.deleteUser(data.userId);

		return { ok: true };
	});
