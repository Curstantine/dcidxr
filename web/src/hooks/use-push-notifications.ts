import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { deletePushSubscription, upsertPushSubscription } from "@/queries/notifications";

const NOTIFICATION_CHANNEL = "dcidxr-notifications";
const SW_PATH = "/sw.js";

export type PushSupportState =
	| "loading"
	| "unsupported"
	| "ios-install-required"
	| "unconfigured"
	| "ready";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
	const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
	const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
	const rawData = atob(base64);
	const output = new Uint8Array(new ArrayBuffer(rawData.length));
	for (let i = 0; i < rawData.length; i++) {
		output[i] = rawData.charCodeAt(i);
	}
	return output;
}

function isIOSBrowser(): boolean {
	if (typeof navigator === "undefined") return false;
	const ua = navigator.userAgent;
	const isClassicIOS = /iPad|iPhone|iPod/.test(ua);
	const isIPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
	return isClassicIOS || isIPadOS;
}

function isStandaloneMode(): boolean {
	if (typeof window === "undefined") return false;
	const nav = navigator as Navigator & { standalone?: boolean };
	return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

function getDeviceLabel(): string {
	if (typeof navigator === "undefined") return "Browser";
	const ua = navigator.userAgent;

	let browser = "Browser";
	if (/Edg\//.test(ua)) browser = "Edge";
	else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
	else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox";
	else if (/Chrome\/|CriOS\//.test(ua)) browser = "Chrome";
	else if (/Safari\//.test(ua)) browser = "Safari";

	let os = "";
	if (
		/iPhone|iPad|iPod/.test(ua) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
	) {
		os = "iOS";
	} else if (/Android/.test(ua)) {
		os = "Android";
	} else if (/Mac OS X|Macintosh/.test(ua)) {
		os = "macOS";
	} else if (/Windows/.test(ua)) {
		os = "Windows";
	} else if (/Linux/.test(ua)) {
		os = "Linux";
	}

	return os ? `${browser} on ${os}` : browser;
}

async function getOrRegisterServiceWorker(): Promise<ServiceWorkerRegistration> {
	const existing = await navigator.serviceWorker.getRegistration("/");
	if (existing) return existing;
	return navigator.serviceWorker.register(SW_PATH, { scope: "/" });
}

export async function unregisterCurrentDevicePushOnLogout(): Promise<void> {
	if (
		typeof window === "undefined" ||
		!("serviceWorker" in navigator) ||
		!("PushManager" in window)
	) {
		return;
	}

	try {
		const registration = await navigator.serviceWorker.getRegistration("/");
		const subscription = await registration?.pushManager.getSubscription();
		if (!subscription) return;

		await Promise.allSettled([
			deletePushSubscription({ data: { endpoint: subscription.endpoint } }),
			subscription.unsubscribe(),
		]);
	} catch {
		// Best-effort cleanup on logout
	}
}

export function useNotificationSync(unreadCount: number | undefined): void {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
		const channel = new BroadcastChannel(NOTIFICATION_CHANNEL);
		const onMessage = (event: MessageEvent) => {
			if (event.data?.type === "push-received") {
				void queryClient.invalidateQueries({ queryKey: ["notificationsUnreadCount"] });
				void queryClient.invalidateQueries({ queryKey: ["notifications"] });
			}
		};
		channel.addEventListener("message", onMessage);
		return () => {
			channel.removeEventListener("message", onMessage);
			channel.close();
		};
	}, [queryClient]);

	useEffect(() => {
		if (typeof navigator === "undefined") return;
		const nav = navigator as Navigator & {
			setAppBadge?: (count?: number) => Promise<void>;
			clearAppBadge?: () => Promise<void>;
		};
		if (unreadCount === undefined) return;
		if (unreadCount > 0 && typeof nav.setAppBadge === "function") {
			void nav.setAppBadge(unreadCount).catch(() => {});
		} else if (unreadCount === 0 && typeof nav.clearAppBadge === "function") {
			void nav.clearAppBadge().catch(() => {});
		}
	}, [unreadCount]);
}

export function usePushNotifications({
	pushConfigured,
	vapidPublicKey,
	serverEndpoints,
}: {
	pushConfigured: boolean;
	vapidPublicKey: string | null;
	serverEndpoints: readonly string[];
}) {
	const queryClient = useQueryClient();
	const [supportState, setSupportState] = useState<PushSupportState>("loading");
	const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
	const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const serverEndpointsKey = serverEndpoints.join("\n");

	useEffect(() => {
		let cancelled = false;

		async function inspect() {
			if (typeof window === "undefined") return;

			if (!pushConfigured || !vapidPublicKey) {
				if (!cancelled) setSupportState("unconfigured");
				return;
			}

			if (isIOSBrowser() && !isStandaloneMode()) {
				if (!cancelled) {
					setPermission("unsupported");
					setSupportState("ios-install-required");
				}
				return;
			}

			if (
				!("serviceWorker" in navigator) ||
				!("PushManager" in window) ||
				!("Notification" in window)
			) {
				if (!cancelled) {
					setPermission("unsupported");
					setSupportState("unsupported");
				}
				return;
			}

			if (!cancelled) {
				setPermission(Notification.permission);
			}

			try {
				const registration = await getOrRegisterServiceWorker();
				const existing = await registration.pushManager.getSubscription();
				if (cancelled) return;

				if (existing) {
					setCurrentEndpoint(existing.endpoint);
					const json = existing.toJSON();
					const knownEndpoints = new Set(
						serverEndpointsKey ? serverEndpointsKey.split("\n") : [],
					);
					if (
						json.keys?.p256dh &&
						json.keys?.auth &&
						!knownEndpoints.has(existing.endpoint)
					) {
						try {
							await upsertPushSubscription({
								data: {
									endpoint: existing.endpoint,
									p256dh: json.keys.p256dh,
									auth: json.keys.auth,
									userAgent: getDeviceLabel(),
								},
							});
							void queryClient.invalidateQueries({
								queryKey: ["notificationSettings"],
							});
						} catch {
							// User can manually re-subscribe if sync fails
						}
					}
				} else {
					setCurrentEndpoint(null);
				}
				setSupportState("ready");
			} catch {
				if (!cancelled) setSupportState("unsupported");
			}
		}

		void inspect();
		return () => {
			cancelled = true;
		};
	}, [pushConfigured, vapidPublicKey, serverEndpointsKey, queryClient]);

	const subscribe = useCallback(async () => {
		if (!vapidPublicKey) {
			throw new Error("Push notifications are not configured on this server.");
		}
		setBusy(true);
		try {
			const nextPermission = await Notification.requestPermission();
			setPermission(nextPermission);
			if (nextPermission !== "granted") {
				throw new Error(
					nextPermission === "denied"
						? "Notification permission was blocked. Enable it in your browser site settings."
						: "Notification permission was dismissed.",
				);
			}

			const registration = await getOrRegisterServiceWorker();
			await navigator.serviceWorker.ready;

			let subscription = await registration.pushManager.getSubscription();
			if (!subscription) {
				subscription = await registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
				});
			}

			const json = subscription.toJSON();
			if (!json.keys?.p256dh || !json.keys?.auth) {
				throw new Error("Browser returned an incomplete push subscription.");
			}

			await upsertPushSubscription({
				data: {
					endpoint: subscription.endpoint,
					p256dh: json.keys.p256dh,
					auth: json.keys.auth,
					userAgent: getDeviceLabel(),
				},
			});

			setCurrentEndpoint(subscription.endpoint);
			await queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		} finally {
			setBusy(false);
		}
	}, [vapidPublicKey, queryClient]);

	const unsubscribe = useCallback(async () => {
		setBusy(true);
		try {
			const registration = await navigator.serviceWorker.getRegistration("/");
			const subscription = await registration?.pushManager.getSubscription();
			const endpoint = subscription?.endpoint ?? currentEndpoint;

			if (endpoint) {
				await deletePushSubscription({ data: { endpoint } });
			}
			if (subscription) {
				await subscription.unsubscribe();
			}

			setCurrentEndpoint(null);
			await queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		} finally {
			setBusy(false);
		}
	}, [currentEndpoint, queryClient]);

	return {
		supportState,
		permission,
		currentEndpoint,
		isSubscribed: currentEndpoint !== null && permission === "granted",
		busy,
		subscribe,
		unsubscribe,
	};
}
