import {
	buildPushPayload,
	type PushSubscription as WebPushSubscription,
} from "@block65/webcrypto-web-push";

import type { QueuedPushDelivery } from "./types";

import { env } from "@/env";

export type PushDeliveryOutcome =
	| { status: "sent"; httpStatus: number }
	| { status: "gone"; httpStatus: number }
	| { status: "retryable"; httpStatus?: number; reason: string }
	| { status: "permanent_error"; httpStatus: number; reason: string };

export function isWebPushConfigured(): boolean {
	return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

export function classifyPushResponseStatus(status: number): PushDeliveryOutcome["status"] {
	if (status >= 200 && status < 300) return "sent";
	if (status === 404 || status === 410) return "gone";
	if (status === 429 || status >= 500) return "retryable";
	return "permanent_error";
}

export async function sendWebPushDelivery(
	delivery: QueuedPushDelivery,
): Promise<PushDeliveryOutcome> {
	if (!isWebPushConfigured()) {
		return { status: "permanent_error", httpStatus: 0, reason: "VAPID keys not configured" };
	}

	const subscription: WebPushSubscription = {
		endpoint: delivery.endpoint,
		expirationTime: null,
		keys: {
			p256dh: delivery.p256dh,
			auth: delivery.auth,
		},
	};

	let request: Awaited<ReturnType<typeof buildPushPayload>>;
	try {
		request = await buildPushPayload(
			{
				data: delivery.payload,
				options: {
					ttl: 86_400,
					urgency: "normal",
				},
			},
			subscription,
			{
				subject: env.VAPID_SUBJECT,
				publicKey: env.VAPID_PUBLIC_KEY,
				privateKey: env.VAPID_PRIVATE_KEY,
			},
		);
	} catch (error) {
		return {
			status: "permanent_error",
			httpStatus: 0,
			reason:
				error instanceof Error
					? error.message.slice(0, 200)
					: "Invalid push subscription or payload",
		};
	}

	try {
		const response = await fetch(delivery.endpoint, {
			method: request.method,
			headers: request.headers,
			body: request.body,
			signal: AbortSignal.timeout(8_000),
		});

		const outcome = classifyPushResponseStatus(response.status);
		if (outcome === "sent") {
			void response.body?.cancel().catch(() => {});
			return { status: "sent", httpStatus: response.status };
		}
		if (outcome === "gone") {
			void response.body?.cancel().catch(() => {});
			return { status: "gone", httpStatus: response.status };
		}
		const bodyText = await response.text().catch(() => "");
		const reason = bodyText.trim().slice(0, 200) || `HTTP ${response.status}`;
		if (outcome === "retryable") {
			return { status: "retryable", httpStatus: response.status, reason };
		}
		return { status: "permanent_error", httpStatus: response.status, reason };
	} catch (error) {
		return {
			status: "retryable",
			reason: error instanceof Error ? error.message : "Network error sending push",
		};
	}
}
