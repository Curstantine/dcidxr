import { env as cfEnv, waitUntil } from "cloudflare:workers";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { canAccessCollections } from "@/auth/roles";

import {
	type NotificationPayload,
	type notificationKindEnum,
	pushSubscription,
	user,
	userFavoriteCircle,
	userNotification,
	userNotificationPreference,
} from "db/schema";

import {
	MAX_DELIVERIES_PER_QUEUE_MESSAGE,
	type NotificationQueueMessage,
	type QueuedPushDelivery,
} from "./types";
import { isWebPushConfigured, sendWebPushDelivery } from "./web-push";

import { db, type DbExecutor, type DbTx, runWithRequestContext } from "@/db";

type NotificationKind = (typeof notificationKindEnum.enumValues)[number];

/**
 * Filters out inserted release names that also appeared in the deleted set of
 * the same diff (e.g. MEGA folder link swaps where the release itself is unchanged).
 */
export function filterTrulyNewReleaseNames(
	insertedNames: readonly string[],
	deletedNames: readonly string[],
): string[] {
	const deletedNorm = new Set(deletedNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
	const seen = new Set<string>();
	const result: string[] = [];

	for (const raw of insertedNames) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (deletedNorm.has(key) || seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}

	return result;
}

function formatCollectionReleaseBody(releaseNames: readonly string[]): string {
	if (releaseNames.length === 0) return "New releases added";
	if (releaseNames.length === 1) {
		return `New release: ${releaseNames[0]}`;
	}
	if (releaseNames.length === 2) {
		return `2 new releases: ${releaseNames[0]}, ${releaseNames[1]}`;
	}
	const remaining = releaseNames.length - 2;
	return `${releaseNames.length} new releases: ${releaseNames[0]}, ${releaseNames[1]} +${remaining} more`;
}

function chunkDeliveries(
	deliveries: readonly QueuedPushDelivery[],
	chunkSize: number = MAX_DELIVERIES_PER_QUEUE_MESSAGE,
): NotificationQueueMessage[] {
	const messages: NotificationQueueMessage[] = [];
	const safeSize = Math.max(1, chunkSize);
	for (let i = 0; i < deliveries.length; i += safeSize) {
		messages.push({ deliveries: deliveries.slice(i, i + safeSize) });
	}
	return messages;
}

export async function createCircleReleaseNotifications(
	executor: DbExecutor,
	input: {
		circleId: number;
		circleName: string;
		addedReleaseNames: readonly string[];
		dedupeKey?: string;
	},
): Promise<number> {
	if (input.addedReleaseNames.length === 0) return 0;

	const rawRecipients = await executor
		.select({ userId: userFavoriteCircle.userId, role: user.role })
		.from(userFavoriteCircle)
		.innerJoin(user, eq(user.id, userFavoriteCircle.userId))
		.leftJoin(
			userNotificationPreference,
			eq(userNotificationPreference.userId, userFavoriteCircle.userId),
		)
		.where(
			and(
				eq(userFavoriteCircle.circleId, input.circleId),
				sql`COALESCE(${userNotificationPreference.collectionReleases}, true) = true`,
			),
		);

	const recipients = rawRecipients.filter((r) => canAccessCollections(r.role));

	if (recipients.length === 0) return 0;

	const body = formatCollectionReleaseBody(input.addedReleaseNames);
	const payload: NotificationPayload = {
		circleName: input.circleName,
		releaseNames: input.addedReleaseNames.slice(0, 5),
		totalAdded: input.addedReleaseNames.length,
	};
	const url = `/?circleId=${input.circleId}`;

	const inserted = await executor
		.insert(userNotification)
		.values(
			recipients.map((r) => ({
				userId: r.userId,
				kind: "collection_release" as const,
				circleId: input.circleId,
				title: input.circleName,
				body,
				url,
				payload,
				dedupeKey: input.dedupeKey ?? null,
			})),
		)
		.onConflictDoNothing()
		.returning({ id: userNotification.id });

	return inserted.length;
}

export async function createPersonalAccountNotification(
	executor: DbExecutor,
	input: {
		userId: string;
		kind: "upload_request_fulfilled" | "submission_reviewed";
		title: string;
		body: string;
		url: string;
		payload?: NotificationPayload;
		dedupeKey?: string;
	},
): Promise<boolean> {
	const [pref] = await executor
		.select({
			uploadRequestFulfilled: userNotificationPreference.uploadRequestFulfilled,
			submissionReviewed: userNotificationPreference.submissionReviewed,
		})
		.from(userNotificationPreference)
		.where(eq(userNotificationPreference.userId, input.userId))
		.limit(1);

	const enabled =
		input.kind === "upload_request_fulfilled"
			? (pref?.uploadRequestFulfilled ?? true)
			: (pref?.submissionReviewed ?? true);

	if (!enabled) return false;

	const inserted = await executor
		.insert(userNotification)
		.values({
			userId: input.userId,
			kind: input.kind,
			title: input.title,
			body: input.body,
			url: input.url,
			payload: input.payload ?? {},
			dedupeKey: input.dedupeKey ?? null,
		})
		.onConflictDoNothing()
		.returning({ id: userNotification.id });

	return inserted.length > 0;
}

type ClaimedNotificationRow = {
	id: number;
	user_id: string;
	kind: NotificationKind;
	circle_id: number | null;
	title: string;
	body: string;
	url: string;
};

const QUEUE_SEND_BATCH_LIMIT = 100;

export async function claimAndEnqueuePendingPushNotifications(limit = 200): Promise<{
	claimed: number;
	enqueuedMessages: number;
	enqueuedDeliveries: number;
	skipped: boolean;
}> {
	const queue = (
		cfEnv as unknown as {
			NOTIFICATIONS_QUEUE?: Queue<NotificationQueueMessage>;
		}
	).NOTIFICATIONS_QUEUE;

	if (!isWebPushConfigured() || !queue) {
		return { claimed: 0, enqueuedMessages: 0, enqueuedDeliveries: 0, skipped: true };
	}

	const claimedResult = await db.execute<ClaimedNotificationRow>(sql`
		WITH pending AS (
			SELECT id
			FROM ${userNotification}
			WHERE ${userNotification.pushEnqueuedAt} IS NULL
			  AND ${userNotification.readAt} IS NULL
			  AND ${userNotification.createdAt} > now() - interval '24 hours'
			ORDER BY ${userNotification.createdAt} ASC, ${userNotification.id} ASC
			LIMIT ${limit}
			FOR UPDATE SKIP LOCKED
		)
		UPDATE ${userNotification} AS n
		SET push_enqueued_at = now()
		FROM pending
		WHERE n.id = pending.id
		RETURNING n.id, n.user_id, n.kind, n.circle_id, n.title, n.body, n.url
	`);

	const claimed = claimedResult.rows;
	if (claimed.length === 0) {
		return { claimed: 0, enqueuedMessages: 0, enqueuedDeliveries: 0, skipped: false };
	}

	const claimedIds = claimed.map((r) => r.id);
	const userIds = Array.from(new Set(claimed.map((r) => r.user_id)));

	const sentNotificationIds = new Set<number>();
	try {
		const [subscriptions, unreadRows] = await Promise.all([
			db
				.select({
					id: pushSubscription.id,
					userId: pushSubscription.userId,
					endpoint: pushSubscription.endpoint,
					p256dh: pushSubscription.p256dh,
					auth: pushSubscription.auth,
				})
				.from(pushSubscription)
				.leftJoin(
					userNotificationPreference,
					eq(userNotificationPreference.userId, pushSubscription.userId),
				)
				.where(
					and(
						inArray(pushSubscription.userId, userIds),
						sql`COALESCE(${userNotificationPreference.pushEnabled}, true) = true`,
					),
				),
			db
				.select({
					userId: userNotification.userId,
					unreadCount: sql<number>`count(*)::int`,
				})
				.from(userNotification)
				.where(
					and(inArray(userNotification.userId, userIds), isNull(userNotification.readAt)),
				)
				.groupBy(userNotification.userId),
		]);

		if (subscriptions.length === 0) {
			return {
				claimed: claimed.length,
				enqueuedMessages: 0,
				enqueuedDeliveries: 0,
				skipped: false,
			};
		}

		const subsByUser = new Map<string, typeof subscriptions>();
		for (const sub of subscriptions) {
			const list = subsByUser.get(sub.userId) ?? [];
			list.push(sub);
			subsByUser.set(sub.userId, list);
		}

		const unreadByUser = new Map<string, number>();
		for (const row of unreadRows) {
			unreadByUser.set(row.userId, row.unreadCount);
		}

		const deliveries: QueuedPushDelivery[] = [];
		for (const row of claimed) {
			const userSubs = subsByUser.get(row.user_id);
			if (!userSubs || userSubs.length === 0) continue;

			const unreadCount = unreadByUser.get(row.user_id) ?? 0;
			if (unreadCount === 0) continue;

			const tag =
				row.circle_id !== null
					? `${row.kind}:circle:${row.circle_id}`
					: `${row.kind}:${row.id}`;

			for (const sub of userSubs) {
				deliveries.push({
					notificationId: row.id,
					subscriptionId: sub.id,
					endpoint: sub.endpoint,
					p256dh: sub.p256dh,
					auth: sub.auth,
					payload: {
						title: row.title,
						body: row.body,
						url: row.url,
						tag,
						unreadCount,
						notificationId: row.id,
					},
				});
			}
		}

		if (deliveries.length === 0) {
			return {
				claimed: claimed.length,
				enqueuedMessages: 0,
				enqueuedDeliveries: 0,
				skipped: false,
			};
		}

		const messages = chunkDeliveries(deliveries, MAX_DELIVERIES_PER_QUEUE_MESSAGE);
		for (let i = 0; i < messages.length; i += QUEUE_SEND_BATCH_LIMIT) {
			const batch = messages.slice(i, i + QUEUE_SEND_BATCH_LIMIT);
			await queue.sendBatch(batch.map((body) => ({ body })));
			for (const msg of batch) {
				for (const item of msg.deliveries) {
					if (item.notificationId !== undefined) {
						sentNotificationIds.add(item.notificationId);
					}
				}
			}
		}

		return {
			claimed: claimed.length,
			enqueuedMessages: messages.length,
			enqueuedDeliveries: deliveries.length,
			skipped: false,
		};
	} catch (error) {
		const unsentIds = claimedIds.filter((id) => !sentNotificationIds.has(id));
		if (unsentIds.length > 0) {
			await db
				.update(userNotification)
				.set({ pushEnqueuedAt: null })
				.where(inArray(userNotification.id, unsentIds))
				.catch((resetError) => {
					console.error(
						"[notifications] Failed to reset push_enqueued_at after error:",
						resetError,
					);
				});
		}
		throw error;
	}
}

export async function notifyUploadRequestFulfilled(
	tx: DbTx,
	params: {
		requestId: number;
		requestTitle: string;
		requestedByUserId: string;
		releaseId: number;
		channel: string;
	},
): Promise<boolean> {
	return createPersonalAccountNotification(tx, {
		userId: params.requestedByUserId,
		kind: "upload_request_fulfilled",
		title: "Upload request fulfilled",
		body: `Your request "${params.requestTitle}" has been fulfilled.`,
		url: `/${params.channel}?releaseId=${params.releaseId}`,
		payload: { channel: params.channel },
		dedupeKey: `upload_request_fulfilled:${params.requestId}:${params.releaseId}`,
	});
}

export function triggerPendingPushDispatch(): void {
	const task = runWithRequestContext(async () => {
		try {
			await claimAndEnqueuePendingPushNotifications();
		} catch (error) {
			console.error("[notifications] Failed to enqueue pending push notifications:", error);
		}
	});

	try {
		waitUntil(task);
	} catch {
		void task;
	}
}

export async function sendTestPushToSubscription(sub: {
	id: number;
	endpoint: string;
	p256dh: string;
	auth: string;
}) {
	const result = await sendWebPushDelivery({
		subscriptionId: sub.id,
		endpoint: sub.endpoint,
		p256dh: sub.p256dh,
		auth: sub.auth,
		payload: {
			title: "Doujin Cafe Indexer",
			body: "Push notifications are active on this device.",
			url: "/",
			tag: "test-notification",
			unreadCount: 0,
		},
	});

	if (result.status === "sent") {
		await db
			.update(pushSubscription)
			.set({ lastSuccessAt: new Date(), consecutiveFailures: 0 })
			.where(eq(pushSubscription.id, sub.id));
	} else if (result.status === "gone") {
		await db.delete(pushSubscription).where(eq(pushSubscription.id, sub.id));
	}

	return result;
}
