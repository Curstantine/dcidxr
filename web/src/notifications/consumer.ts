import { env as cfEnv } from "cloudflare:workers";
import { and, gte, inArray, sql } from "drizzle-orm";

import { pushSubscription } from "db/schema";

import {
	MAX_CONSECUTIVE_PUSH_FAILURES,
	type NotificationQueueMessage,
	type QueuedPushDelivery,
} from "./types";
import { isWebPushConfigured, sendWebPushDelivery } from "./web-push";

import { db } from "@/db";

const MAX_PARTIAL_RETRIES = 3;
const RETRY_DELAY_SECONDS = 60;

export async function handleNotificationQueueBatch(
	batch: MessageBatch<NotificationQueueMessage>,
): Promise<void> {
	if (!isWebPushConfigured()) {
		console.warn("[notifications:consumer] VAPID keys not configured; acknowledging batch.");
		batch.ackAll();
		return;
	}

	const queue = (
		cfEnv as unknown as {
			NOTIFICATIONS_QUEUE?: Queue<NotificationQueueMessage>;
		}
	).NOTIFICATIONS_QUEUE;

	const sentSubIds = new Set<number>();
	const goneSubIds = new Set<number>();
	const permanentErrorSubIds = new Set<number>();

	for (const message of batch.messages) {
		const deliveries = message.body?.deliveries ?? [];
		if (deliveries.length === 0) {
			message.ack();
			continue;
		}

		const outcomes = await Promise.all(
			deliveries.map(async (delivery) => ({
				delivery,
				outcome: await sendWebPushDelivery(delivery),
			})),
		);

		const retryDeliveries: QueuedPushDelivery[] = [];
		for (const { delivery, outcome } of outcomes) {
			switch (outcome.status) {
				case "sent":
					sentSubIds.add(delivery.subscriptionId);
					break;
				case "gone":
					goneSubIds.add(delivery.subscriptionId);
					break;
				case "permanent_error":
					permanentErrorSubIds.add(delivery.subscriptionId);
					console.warn(
						`[notifications:consumer] Permanent push failure (${outcome.httpStatus}) for sub=${delivery.subscriptionId}: ${outcome.reason}`,
					);
					break;
				case "retryable":
					retryDeliveries.push(delivery);
					console.warn(
						`[notifications:consumer] Retryable push failure (${outcome.httpStatus ?? "net"}) for sub=${delivery.subscriptionId}: ${outcome.reason}`,
					);
					break;
			}
		}

		if (retryDeliveries.length === 0) {
			message.ack();
		} else if (retryDeliveries.length === deliveries.length) {
			message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
		} else if (queue && message.attempts < MAX_PARTIAL_RETRIES) {
			// Re-enqueue only the failed subset so already-delivered subscriptions do not get duplicates.
			await queue.send(
				{ deliveries: retryDeliveries },
				{ delaySeconds: RETRY_DELAY_SECONDS },
			);
			message.ack();
		} else {
			message.ack();
		}
	}

	// Keep ID sets disjoint so concurrent updates cannot conflict or deadlock.
	for (const id of goneSubIds) {
		sentSubIds.delete(id);
		permanentErrorSubIds.delete(id);
	}
	for (const id of sentSubIds) {
		permanentErrorSubIds.delete(id);
	}

	const now = new Date();
	const dbTasks: Promise<unknown>[] = [];

	if (goneSubIds.size > 0) {
		dbTasks.push(
			db.delete(pushSubscription).where(inArray(pushSubscription.id, Array.from(goneSubIds))),
		);
	}

	if (sentSubIds.size > 0) {
		dbTasks.push(
			db
				.update(pushSubscription)
				.set({ lastSuccessAt: now, consecutiveFailures: 0 })
				.where(inArray(pushSubscription.id, Array.from(sentSubIds))),
		);
	}

	if (permanentErrorSubIds.size > 0) {
		const ids = Array.from(permanentErrorSubIds);
		dbTasks.push(
			(async () => {
				await db
					.update(pushSubscription)
					.set({
						consecutiveFailures: sql`${pushSubscription.consecutiveFailures} + 1`,
					})
					.where(inArray(pushSubscription.id, ids));

				await db
					.delete(pushSubscription)
					.where(
						and(
							inArray(pushSubscription.id, ids),
							gte(
								pushSubscription.consecutiveFailures,
								MAX_CONSECUTIVE_PUSH_FAILURES,
							),
						),
					);
			})(),
		);
	}

	if (dbTasks.length > 0) {
		await Promise.all(dbTasks);
	}
}
