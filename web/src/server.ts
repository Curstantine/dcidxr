import handler from "@tanstack/react-start/server-entry";

import { paraglideMiddleware } from "@/paraglide/server";

import type { NotificationQueueMessage } from "@/notifications/types";

import { runWithRequestContext } from "@/db";
import { handleNotificationQueueBatch } from "@/notifications/consumer";

export default {
	fetch(req: Request): Promise<Response> {
		return paraglideMiddleware(req, () => handler.fetch(req));
	},
	async queue(batch: MessageBatch<NotificationQueueMessage>): Promise<void> {
		await runWithRequestContext(() => handleNotificationQueueBatch(batch));
	},
};
