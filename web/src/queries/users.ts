import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { APIError } from "better-auth/api";
import { and, eq, ne, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { APP_ROLES, getPrimaryRole, isAdminRole } from "@/auth/roles";

import { account, session, user } from "db/schema";

import { adminAuthMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { UserItem } from "@/types/users";

import { sortOptionSchema } from "./search-helpers";

import { auth } from "@/auth";
import { db } from "@/db";

const userIdSchema = z.string().check(z.minLength(1, "User ID is required"));

const passwordSchema = z
	.string()
	.check(z.minLength(8, "Password must be at least 8 characters"))
	.check(z.maxLength(128, "Password must be at most 128 characters"));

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

async function revokeSessionsForTarget(
	context: {
		auth: { headers: Headers; session: { user: { id: string }; session: { id: string } } };
	},
	targetUserId: string,
): Promise<void> {
	if (targetUserId === context.auth.session.user.id) {
		await db
			.delete(session)
			.where(
				and(
					eq(session.userId, targetUserId),
					ne(session.id, context.auth.session.session.id),
				),
			);
	} else {
		await auth.api.revokeUserSessions({
			headers: context.auth.headers,
			body: { userId: targetUserId },
		});
	}
}

export const usersSearchInput = z.object({
	search: z.optional(z.string().check(z.trim())),
	provider: z._default(z.optional(z.enum(["all", "credential", "discord"])), "all"),
	sort: sortOptionSchema,
});

export const fetchUsers = createServerFn({ method: "GET" })
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context }) => {
		const now = new Date();

		const rows = await db
			.select({
				id: user.id,
				name: user.name,
				email: user.email,
				emailVerified: user.emailVerified,
				role: user.role,
				createdAt: user.createdAt,
				updatedAt: user.updatedAt,
				providers: sql<string[]>`COALESCE(
					ARRAY(
						SELECT DISTINCT ${account.providerId}
						FROM ${account}
						WHERE ${account.userId} = ${user.id}
					),
					ARRAY[]::text[]
				)`,
				activeSessionCount: sql<number>`(
					SELECT count(*)::int
					FROM ${session}
					WHERE ${session.userId} = ${user.id}
					  AND ${session.expiresAt} > ${now}
				)`,
			})
			.from(user)
			.orderBy(sql`lower(${user.name}) asc`, sql`${user.id} asc`);

		let emailCount = 0;
		let discordCount = 0;
		let activeSessions = 0;

		const users: UserItem[] = [];

		for (const row of rows) {
			const providers = row.providers ?? [];
			const activeSessionCount = row.activeSessionCount;

			if (providers.includes("credential")) emailCount += 1;
			if (providers.includes("discord")) discordCount += 1;
			activeSessions += activeSessionCount;

			users.push({
				id: row.id,
				name: row.name,
				email: row.email,
				emailVerified: row.emailVerified,
				createdAt: row.createdAt,
				updatedAt: row.updatedAt,
				providers,
				activeSessionCount,
				role: getPrimaryRole(row.role),
				isAdmin: isAdminRole(row.role),
				isCurrentUser: row.id === context.auth.session.user.id,
			});
		}

		return {
			users,
			summary: {
				total: rows.length,
				emailCount,
				discordCount,
				activeSessions,
			},
		};
	});

export const usersQueryOptions = () =>
	queryOptions({
		queryKey: ["users"],
		queryFn: () => fetchUsers(),
	});

export const createEmailUserInput = z.object({
	email: z.pipe(z.string().check(z.trim()), z.email("Enter a valid email address")),
	password: passwordSchema,
	name: z.optional(
		z.string().check(z.trim(), z.maxLength(100, "Name must be at most 100 characters")),
	),
	role: z._default(z.optional(z.enum(APP_ROLES)), "user"),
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
					role: data.role,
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
	userId: userIdSchema,
	newPassword: passwordSchema,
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
				await revokeSessionsForTarget(context, data.userId);
			}
		} catch (error) {
			rethrowAuthApiError(error);
		}

		return { ok: true };
	});

const revokeUserSessionsInput = z.object({
	userId: userIdSchema,
});

export const revokeUserSessions = createServerFn({ method: "POST" })
	.validator(revokeUserSessionsInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		try {
			await revokeSessionsForTarget(context, data.userId);
		} catch (error) {
			rethrowAuthApiError(error);
		}

		return { ok: true };
	});

const setUserRoleInput = z.object({
	userId: userIdSchema,
	role: z.enum(APP_ROLES),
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

const deleteUserInput = z.object({
	userId: userIdSchema,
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
