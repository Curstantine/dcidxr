import handler from "@tanstack/react-start/server-entry";

import type { NotificationQueueMessage } from "@/notifications/types";

import { runWithRequestContext } from "@/db";
import { handleNotificationQueueBatch } from "@/notifications/consumer";

export default {
	fetch: handler.fetch,
	async queue(batch: MessageBatch<NotificationQueueMessage>): Promise<void> {
		await runWithRequestContext(() => handleNotificationQueueBatch(batch));
	},
};
