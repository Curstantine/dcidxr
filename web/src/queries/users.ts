import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { APIError } from "better-auth/api";
import { and, eq, ne } from "drizzle-orm";
import * as z from "zod/mini";

import { isAdminRole } from "@/auth/func";

import { session } from "@/db/schema";

import { adminAuthMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { UserItem } from "@/types/users";

import { auth } from "@/auth";
import { db } from "@/db";

function rethrowAuthApiError(error: unknown): never {
	if (error instanceof APIError) {
		if (error.body?.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
			setResponseStatus(409);
			throw new Error("A user with this email already exists.");
		}
		setResponseStatus(error.statusCode);
		throw new Error(error.body?.message ?? error.message);
	}
	throw error;
}

export const fetchUsersInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	provider: z._default(z.optional(z.enum(["all", "credential", "discord"])), "all"),
});

export const fetchUsers = createServerFn({ method: "GET" })
	.validator(fetchUsersInput)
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
				role: true,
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

		const mapped: UserItem[] = [];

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
				isAdmin: isAdminRole(row.role),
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

export type FetchUsersShape = Awaited<ReturnType<typeof fetchUsers>>;

export const usersQueryOptions = ({ search, provider }: z.input<typeof fetchUsersInput>) =>
	queryOptions({
		queryKey: ["users", search, provider],
		queryFn: () =>
			fetchUsers({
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
	.handler(async ({ context, data }) => {
		const email = data.email.toLowerCase();
		const name = data.name && data.name.length > 0 ? data.name : email.split("@")[0];

		try {
			const created = await auth.api.createUser({
				headers: context.auth.headers,
				body: {
					email,
					password: data.password,
					name,
					role: "user",
				},
			});

			return {
				id: created.user.id,
				email: created.user.email,
				name: created.user.name,
			};
		} catch (error) {
			rethrowAuthApiError(error);
		}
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
		const cred = await db.query.account.findFirst({
			columns: { id: true },
			where: { userId: data.userId, providerId: "credential" },
		});
		if (!cred) {
			setResponseStatus(400);
			throw new Error("This user does not have an email/password account.");
		}

		try {
			await auth.api.setUserPassword({
				headers: context.auth.headers,
				body: {
					userId: data.userId,
					newPassword: data.newPassword,
				},
			});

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
					await auth.api.revokeUserSessions({
						headers: context.auth.headers,
						body: { userId: data.userId },
					});
				}
			}
		} catch (error) {
			rethrowAuthApiError(error);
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
			try {
				await auth.api.revokeUserSessions({
					headers: context.auth.headers,
					body: { userId: data.userId },
				});
			} catch (error) {
				rethrowAuthApiError(error);
			}
		}

		return { ok: true };
	});

export const setUserRoleInput = z.object({
	userId: z.string().check(z.minLength(1, "User ID is required")),
	role: z.enum(["admin", "user"]),
});

export const setUserRole = createServerFn({ method: "POST" })
	.validator(setUserRoleInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		if (data.userId === context.auth.session.user.id) {
			setResponseStatus(400);
			throw new Error("You cannot change your own role.");
		}

		try {
			await auth.api.setRole({
				headers: context.auth.headers,
				body: {
					userId: data.userId,
					role: data.role,
				},
			});
		} catch (error) {
			rethrowAuthApiError(error);
		}

		return { ok: true };
	});

export const deleteUserInput = z.object({
	userId: z.string().check(z.minLength(1, "User ID is required")),
});

export const deleteUser = createServerFn({ method: "POST" })
	.validator(deleteUserInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		if (data.userId === context.auth.session.user.id) {
			setResponseStatus(400);
			throw new Error("You cannot delete your own account.");
		}

		const target = await db.query.user.findFirst({
			columns: { id: true, role: true },
			where: { id: data.userId },
		});
		if (!target) {
			setResponseStatus(404);
			throw new Error("User not found.");
		}

		if (isAdminRole(target.role)) {
			setResponseStatus(400);
			throw new Error(
				"Admin accounts cannot be deleted directly. Remove their admin role first.",
			);
		}

		try {
			await auth.api.removeUser({
				headers: context.auth.headers,
				body: { userId: data.userId },
			});
		} catch (error) {
			rethrowAuthApiError(error);
		}

		return { ok: true };
	});
