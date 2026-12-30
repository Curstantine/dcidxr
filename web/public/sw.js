const NOTIFICATION_CHANNEL = "dcidxr-notifications";

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

function sanitizeTargetUrl(rawUrl) {
	if (typeof rawUrl !== "string" || !rawUrl.startsWith("/") || rawUrl.startsWith("//")) {
		return "/";
	}
	return rawUrl;
}

self.addEventListener("push", (event) => {
	let payload = {
		title: "Doujin Cafe Indexer",
		body: "New release activity",
		url: "/",
		tag: "dcidxr-notification",
		unreadCount: 0,
	};

	if (event.data) {
		try {
			const parsed = event.data.json();
			if (parsed && typeof parsed === "object") {
				payload = {
					title:
						typeof parsed.title === "string" && parsed.title
							? parsed.title
							: payload.title,
					body: typeof parsed.body === "string" ? parsed.body : payload.body,
					url: sanitizeTargetUrl(parsed.url),
					tag: typeof parsed.tag === "string" && parsed.tag ? parsed.tag : payload.tag,
					unreadCount: typeof parsed.unreadCount === "number" ? parsed.unreadCount : 0,
					notificationId:
						typeof parsed.notificationId === "number"
							? parsed.notificationId
							: undefined,
				};
			}
		} catch {
			const text = event.data.text();
			if (text) {
				payload.body = text;
			}
		}
	}

	event.waitUntil(
		(async () => {
			await self.registration.showNotification(payload.title, {
				body: payload.body,
				icon: "/icon.png",
				badge: "/icon.png",
				tag: payload.tag,
				renotify: true,
				data: {
					url: payload.url,
					notificationId: payload.notificationId,
				},
			});

			if (
				typeof payload.unreadCount === "number" &&
				payload.unreadCount > 0 &&
				self.navigator &&
				typeof self.navigator.setAppBadge === "function"
			) {
				try {
					await self.navigator.setAppBadge(payload.unreadCount);
				} catch {
					// Ignore unsupported badging environments
				}
			}

			if (typeof BroadcastChannel !== "undefined") {
				try {
					const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
					channel.postMessage({
						type: "push-received",
						notificationId: payload.notificationId,
					});
					channel.close();
				} catch {
					// Ignore channel errors
				}
			}
		})(),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const targetPath = sanitizeTargetUrl(event.notification.data?.url);
	const targetUrl = new URL(targetPath, self.location.origin).href;

	event.waitUntil(
		(async () => {
			const windowClients = await self.clients.matchAll({
				type: "window",
				includeUncontrolled: true,
			});

			for (const client of windowClients) {
				let sameOrigin = false;
				try {
					sameOrigin = new URL(client.url).origin === self.location.origin;
				} catch {
					sameOrigin = false;
				}
				if (sameOrigin && "focus" in client) {
					try {
						if ("navigate" in client && client.url !== targetUrl) {
							await client.navigate(targetUrl);
						}
						await client.focus();
						return;
					} catch {
						// Fall through to openWindow
					}
				}
			}

			if (self.clients.openWindow) {
				await self.clients.openWindow(targetUrl);
			}
		})(),
	);
});

self.addEventListener("pushsubscriptionchange", (event) => {
	const key = event.oldSubscription?.options?.applicationServerKey;
	if (!key) return;

	event.waitUntil(
		(async () => {
			try {
				const subscription = await self.registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: key,
				});
				const windowClients = await self.clients.matchAll({
					type: "window",
					includeUncontrolled: true,
				});
				const oldEndpoint = event.oldSubscription?.endpoint ?? null;
				for (const client of windowClients) {
					client.postMessage({
						type: "PUSH_SUBSCRIPTION_CHANGED",
						oldEndpoint,
						subscription: subscription.toJSON(),
					});
				}
			} catch {
				// Client reconciles subscription on next app load
			}
		})(),
	);
});
