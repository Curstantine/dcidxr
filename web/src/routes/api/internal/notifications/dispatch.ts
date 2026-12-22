import { createFileRoute } from "@tanstack/react-router";

import { env } from "@/env";
import { claimAndEnqueuePendingPushNotifications } from "@/notifications/dispatch";

async function timingSafeTokenEqual(provided: string, expected: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(provided)),
		crypto.subtle.digest("SHA-256", encoder.encode(expected)),
	]);
	const viewA = new Uint8Array(a);
	const viewB = new Uint8Array(b);
	let diff = 0;
	for (let i = 0; i < viewA.length; i++) {
		diff |= viewA[i] ^ viewB[i];
	}
	return diff === 0;
}

export const Route = createFileRoute("/api/internal/notifications/dispatch")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const expectedSecret = env.NOTIFICATION_DISPATCH_SECRET;
				if (!expectedSecret) {
					return Response.json(
						{ error: "Notification dispatch secret is not configured." },
						{ status: 503 },
					);
				}

				const authHeader = request.headers.get("authorization") ?? "";
				const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
				if (!match || !(await timingSafeTokenEqual(match[1], expectedSecret))) {
					return Response.json({ error: "Unauthorized" }, { status: 401 });
				}

				let totalClaimed = 0;
				let totalMessages = 0;
				let totalDeliveries = 0;
				let skipped = false;

				// Drain up to 1,000 pending notifications per webhook invocation (5 x 200).
				for (let round = 0; round < 5; round++) {
					const batch = await claimAndEnqueuePendingPushNotifications(200);
					totalClaimed += batch.claimed;
					totalMessages += batch.enqueuedMessages;
					totalDeliveries += batch.enqueuedDeliveries;
					skipped = batch.skipped;
					if (batch.skipped || batch.claimed < 200) {
						break;
					}
				}

				return Response.json({
					ok: true,
					claimed: totalClaimed,
					enqueuedMessages: totalMessages,
					enqueuedDeliveries: totalDeliveries,
					skipped,
				});
			},
		},
	},
});
