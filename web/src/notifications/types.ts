export type PushPayload = {
	title: string;
	body: string;
	url: string;
	tag: string;
	unreadCount: number;
	notificationId?: number;
};

export type QueuedPushDelivery = {
	notificationId?: number;
	subscriptionId: number;
	endpoint: string;
	p256dh: string;
	auth: string;
	payload: PushPayload;
};

export type NotificationQueueMessage = {
	deliveries: QueuedPushDelivery[];
};

/**
 * Maximum push deliveries packed into a single Cloudflare Queue message.
 * With consumer maxBatchSize=2, each invocation sends at most 20 outbound push
 * requests, staying comfortably under the Workers Free 50-subrequest limit.
 */
export const MAX_DELIVERIES_PER_QUEUE_MESSAGE = 10;

export const MAX_CONSECUTIVE_PUSH_FAILURES = 10;
