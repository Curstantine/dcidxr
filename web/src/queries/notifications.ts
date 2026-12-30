import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { canAccessCollections } from "@/auth/roles";

import {
	pushSubscription,
	userFavoriteCircle,
	userNotification,
	userNotificationPreference,
} from "db/schema";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { positiveIdSchema } from "./validation-helpers";

import { db } from "@/db";
import { env } from "@/env";
import { sendTestPushToSubscription } from "@/notifications/dispatch";
import { isWebPushConfigured } from "@/notifications/web-push";

const NOTIFICATIONS_PAGE_SIZE = 20;

const DEFAULT_PREFERENCES = {
	pushEnabled: true,
	collectionReleases: true,
	uploadRequestFulfilled: true,
	submissionReviewed: true,
};

export const fetchNotificationSettings = createServerFn({ method: "GET" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context }) => {
		const userId = context.auth.session.user.id;
		const hasCollectionsAccess = canAccessCollections(context.auth.session.user.role);
		const pushConfigured = isWebPushConfigured();

		const [[pref], subs, favRows] = await Promise.all([
			db
				.select({
					pushEnabled: userNotificationPreference.pushEnabled,
					collectionReleases: userNotificationPreference.collectionReleases,
					uploadRequestFulfilled: userNotificationPreference.uploadRequestFulfilled,
					submissionReviewed: userNotificationPreference.submissionReviewed,
				})
				.from(userNotificationPreference)
				.where(eq(userNotificationPreference.userId, userId))
				.limit(1),
			db
				.select({
					id: pushSubscription.id,
					endpoint: pushSubscription.endpoint,
					userAgent: pushSubscription.userAgent,
					createdAt: pushSubscription.createdAt,
					lastSuccessAt: pushSubscription.lastSuccessAt,
				})
				.from(pushSubscription)
				.where(eq(pushSubscription.userId, userId))
				.orderBy(desc(pushSubscription.createdAt)),
			hasCollectionsAccess
				? db
						.select({ total: count() })
						.from(userFavoriteCircle)
						.where(eq(userFavoriteCircle.userId, userId))
				: Promise.resolve([{ total: 0 }]),
		]);

		return {
			pushConfigured,
			vapidPublicKey: pushConfigured ? (env.VAPID_PUBLIC_KEY ?? null) : null,
			preferences: pref ?? DEFAULT_PREFERENCES,
			subscriptions: subs,
			favoriteCount: favRows[0]?.total ?? 0,
		};
	});

export type NotificationSettingsShape = Awaited<ReturnType<typeof fetchNotificationSettings>>;

export const notificationSettingsQueryOptions = () =>
	queryOptions({
		queryKey: ["notificationSettings"],
		queryFn: () => fetchNotificationSettings(),
		staleTime: 30_000,
	});

export const updateNotificationPreferencesInput = z.object({
	pushEnabled: z.boolean(),
	collectionReleases: z.boolean(),
	uploadRequestFulfilled: z.boolean(),
	submissionReviewed: z.boolean(),
});

export const updateNotificationPreferences = createServerFn({ method: "POST" })
	.validator(updateNotificationPreferencesInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;

		await db
			.insert(userNotificationPreference)
			.values({
				userId,
				pushEnabled: data.pushEnabled,
				collectionReleases: data.collectionReleases,
				uploadRequestFulfilled: data.uploadRequestFulfilled,
				submissionReviewed: data.submissionReviewed,
			})
			.onConflictDoUpdate({
				target: userNotificationPreference.userId,
				set: {
					pushEnabled: data.pushEnabled,
					collectionReleases: data.collectionReleases,
					uploadRequestFulfilled: data.uploadRequestFulfilled,
					submissionReviewed: data.submissionReviewed,
					updatedAt: new Date(),
				},
			});

		return data;
	});

const httpsPushEndpointSchema = z
	.string()
	.check(z.trim(), z.minLength(1), z.maxLength(2048), z.url("Invalid push endpoint URL"))
	.check(
		z.refine((value) => {
			try {
				return new URL(value).protocol === "https:";
			} catch {
				return false;
			}
		}, "Push endpoint must use HTTPS"),
	);

const base64UrlKeySchema = z
	.string()
	.check(z.trim(), z.minLength(16), z.maxLength(512), z.regex(/^[A-Za-z0-9_-]+={0,2}$/));

export const upsertPushSubscriptionInput = z.object({
	endpoint: httpsPushEndpointSchema,
	p256dh: base64UrlKeySchema,
	auth: base64UrlKeySchema,
	userAgent: z.optional(z.nullable(z.string().check(z.trim(), z.maxLength(120)))),
});

export const upsertPushSubscription = createServerFn({ method: "POST" })
	.validator(upsertPushSubscriptionInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const userAgent = data.userAgent?.trim() || null;

		const [row] = await db
			.insert(pushSubscription)
			.values({
				userId,
				endpoint: data.endpoint,
				p256dh: data.p256dh,
				auth: data.auth,
				userAgent,
				consecutiveFailures: 0,
			})
			.onConflictDoUpdate({
				target: pushSubscription.endpoint,
				set: {
					userId,
					p256dh: data.p256dh,
					auth: data.auth,
					userAgent,
					consecutiveFailures: 0,
				},
			})
			.returning({
				id: pushSubscription.id,
				endpoint: pushSubscription.endpoint,
				userAgent: pushSubscription.userAgent,
				createdAt: pushSubscription.createdAt,
				lastSuccessAt: pushSubscription.lastSuccessAt,
			});

		return row;
	});

const deletePushSubscriptionInput = z
	.object({
		id: z.optional(positiveIdSchema),
		endpoint: z.optional(httpsPushEndpointSchema),
	})
	.check(
		z.refine(
			(val) => val.id !== undefined || val.endpoint !== undefined,
			"Provide either subscription id or endpoint.",
		),
	);

export const deletePushSubscription = createServerFn({ method: "POST" })
	.validator(deletePushSubscriptionInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;

		if (data.id !== undefined) {
			await db
				.delete(pushSubscription)
				.where(and(eq(pushSubscription.id, data.id), eq(pushSubscription.userId, userId)));
		} else if (data.endpoint !== undefined) {
			await db
				.delete(pushSubscription)
				.where(
					and(
						eq(pushSubscription.endpoint, data.endpoint),
						eq(pushSubscription.userId, userId),
					),
				);
		}

		return { ok: true };
	});

const sendTestPushInput = z.object({
	endpoint: httpsPushEndpointSchema,
});

export const sendTestPushNotification = createServerFn({ method: "POST" })
	.validator(sendTestPushInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { endpoint } }) => {
		if (!isWebPushConfigured()) {
			setResponseStatus(503);
			throw new Error("Push notifications are not configured on this server.");
		}

		const userId = context.auth.session.user.id;
		const [sub] = await db
			.select({
				id: pushSubscription.id,
				endpoint: pushSubscription.endpoint,
				p256dh: pushSubscription.p256dh,
				auth: pushSubscription.auth,
			})
			.from(pushSubscription)
			.where(
				and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint)),
			)
			.limit(1);

		if (!sub) {
			setResponseStatus(404);
			throw new Error("This device is not subscribed to push notifications.");
		}

		const outcome = await sendTestPushToSubscription(sub);
		if (outcome.status === "sent") {
			return { ok: true as const };
		}
		if (outcome.status === "gone") {
			setResponseStatus(410);
			throw new Error(
				"Push subscription expired and was removed. Re-enable push notifications on this device.",
			);
		}

		setResponseStatus(502);
		throw new Error(`Push delivery failed: ${outcome.reason}`);
	});

export const fetchUnreadNotificationCount = createServerFn({ method: "GET" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context }) => {
		const userId = context.auth.session.user.id;
		const [row] = await db
			.select({ total: count() })
			.from(userNotification)
			.where(and(eq(userNotification.userId, userId), isNull(userNotification.readAt)));

		return row?.total ?? 0;
	});

export const unreadNotificationCountQueryOptions = () =>
	queryOptions({
		queryKey: ["notificationsUnreadCount"],
		queryFn: () => fetchUnreadNotificationCount(),
		staleTime: 30_000,
	});

const ISO_UTC_CURSOR_RE =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

const fetchNotificationsInput = z.object({
	cursor: z.optional(positiveIdSchema),
	cursorCreatedAt: z.optional(z.string()),
});

export const fetchNotifications = createServerFn({ method: "GET" })
	.validator(fetchNotificationsInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { cursor, cursorCreatedAt } }) => {
		const userId = context.auth.session.user.id;

		let cursorCondition = undefined;
		if (
			cursor !== undefined &&
			cursorCreatedAt &&
			ISO_UTC_CURSOR_RE.test(cursorCreatedAt) &&
			!Number.isNaN(Date.parse(cursorCreatedAt))
		) {
			cursorCondition = sql`(${userNotification.createdAt}, ${userNotification.id}) < (${cursorCreatedAt}::timestamptz, ${cursor})`;
		}

		const rows = await db
			.select({
				id: userNotification.id,
				kind: userNotification.kind,
				circleId: userNotification.circleId,
				title: userNotification.title,
				body: userNotification.body,
				url: userNotification.url,
				payload: userNotification.payload,
				readAt: userNotification.readAt,
				createdAt: userNotification.createdAt,
				sortCursor: sql<string>`to_char(${userNotification.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
			})
			.from(userNotification)
			.where(
				cursorCondition
					? and(eq(userNotification.userId, userId), cursorCondition)
					: eq(userNotification.userId, userId),
			)
			.orderBy(desc(userNotification.createdAt), desc(userNotification.id))
			.limit(NOTIFICATIONS_PAGE_SIZE);

		return { notifications: rows };
	});

export type FetchNotificationsShape = Awaited<ReturnType<typeof fetchNotifications>>;

type NotificationsPageParam = { cursor: number; cursorCreatedAt: string } | undefined;

export const notificationsInfiniteQueryOptions = () =>
	infiniteQueryOptions({
		queryKey: ["notifications"],
		initialPageParam: undefined as NotificationsPageParam,
		queryFn: ({ pageParam }) => fetchNotifications({ data: pageParam ?? {} }),
		getNextPageParam: (lastPage): NotificationsPageParam => {
			if (lastPage.notifications.length < NOTIFICATIONS_PAGE_SIZE) return undefined;
			const last = lastPage.notifications.at(-1);
			if (!last) return undefined;
			return { cursor: last.id, cursorCreatedAt: last.sortCursor };
		},
		staleTime: 15_000,
	});

const markNotificationsReadInput = z.object({
	ids: z.optional(z.array(positiveIdSchema).check(z.maxLength(100))),
	all: z.optional(z.boolean()),
});

export const markNotificationsRead = createServerFn({ method: "POST" })
	.validator(markNotificationsReadInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const now = new Date();

		if (data.all) {
			await db
				.update(userNotification)
				.set({ readAt: now })
				.where(and(eq(userNotification.userId, userId), isNull(userNotification.readAt)));
			return { ok: true };
		}

		if (data.ids && data.ids.length > 0) {
			await db
				.update(userNotification)
				.set({ readAt: now })
				.where(
					and(
						eq(userNotification.userId, userId),
						inArray(userNotification.id, data.ids),
						isNull(userNotification.readAt),
					),
				);
		}

		return { ok: true };
	});

export const clearReadNotifications = createServerFn({ method: "POST" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context }) => {
		const userId = context.auth.session.user.id;

		const result = await db
			.delete(userNotification)
			.where(and(eq(userNotification.userId, userId), isNotNull(userNotification.readAt)))
			.returning({ id: userNotification.id });

		return { deleted: result.length };
	});
