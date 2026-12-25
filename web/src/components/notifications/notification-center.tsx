import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { Checkbox } from "@/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { toast } from "@/components/toast";

import {
	clearReadNotifications,
	deletePushSubscription,
	markNotificationsRead,
	notificationsInfiniteQueryOptions,
	notificationSettingsQueryOptions,
	sendTestPushNotification,
	unreadNotificationCountQueryOptions,
	updateNotificationPreferences,
} from "@/queries/notifications";

import { formatDateDisplay } from "@/utils/date";

import { useNotificationSync, usePushNotifications } from "@/hooks/use-push-notifications";

export function NotificationCenterTrigger() {
	const [open, setOpen] = useState(false);
	const { data: unreadCount } = useQuery(unreadNotificationCountQueryOptions());

	useNotificationSync(unreadCount);

	const count = unreadCount ?? 0;
	const triggerLabel =
		count > 0 ? m.notifications_unread_aria({ count }) : m.notifications_title();

	return (
		<>
			<Button
				type="button"
				size="icon-sm"
				variant="ghost"
				aria-label={triggerLabel}
				title={triggerLabel}
				onClick={() => setOpen(true)}
				className="relative"
			>
				<span className="iconify size-3.5 lucide--bell" aria-hidden="true" />
				{count > 0 && (
					<span
						aria-hidden="true"
						className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
					/>
				)}
			</Button>

			{open && (
				<NotificationCenterDialog
					open={open}
					unreadCount={count}
					onClose={() => setOpen(false)}
				/>
			)}
		</>
	);
}

type DialogTab = "inbox" | "settings";

function NotificationCenterDialog({
	open,
	unreadCount,
	onClose,
}: {
	open: boolean;
	unreadCount: number;
	onClose: () => void;
}) {
	const [tab, setTab] = useState<DialogTab>("inbox");

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.notifications_title()}</DialogTitle>
					<DialogDescription>{m.notifications_description()}</DialogDescription>
				</DialogHeader>

				<div
					role="tablist"
					aria-label={m.notifications_sections_aria()}
					className="flex items-center gap-1 border-b border-border pb-2"
				>
					<Button
						type="button"
						role="tab"
						aria-selected={tab === "inbox"}
						size="sm"
						variant={tab === "inbox" ? "secondary" : "ghost"}
						onClick={() => setTab("inbox")}
						className="h-7 gap-1.5 px-2.5 text-xs"
					>
						<span className="iconify size-3.5 lucide--inbox" aria-hidden="true" />
						<span>{m.notifications_tab_inbox()}</span>
						{unreadCount > 0 && (
							<span className="text-muted-foreground">
								[{unreadCount > 99 ? "99+" : unreadCount}]
							</span>
						)}
					</Button>
					<Button
						type="button"
						role="tab"
						aria-selected={tab === "settings"}
						size="sm"
						variant={tab === "settings" ? "secondary" : "ghost"}
						onClick={() => setTab("settings")}
						className="h-7 gap-1.5 px-2.5 text-xs"
					>
						<span
							className="iconify size-3.5 lucide--sliders-horizontal"
							aria-hidden="true"
						/>
						<span>{m.notifications_tab_settings()}</span>
					</Button>
				</div>

				{tab === "inbox" ? (
					<NotificationsInboxTab
						unreadCount={unreadCount}
						onClose={onClose}
						onOpenSettings={() => setTab("settings")}
					/>
				) : (
					<NotificationsSettingsTab onClose={onClose} />
				)}
			</DialogContent>
		</Dialog>
	);
}

function getNotificationIcon(kind: string): string {
	switch (kind) {
		case "collection_release":
		case "collection_status":
			return "lucide--disc-3";
		case "upload_request_fulfilled":
			return "lucide--circle-check";
		case "submission_reviewed":
			return "lucide--file-check";
		default:
			return "lucide--bell";
	}
}

function NotificationsInboxTab({
	unreadCount,
	onClose,
	onOpenSettings,
}: {
	unreadCount: number;
	onClose: () => void;
	onOpenSettings: () => void;
}) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const { data, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
		notificationsInfiniteQueryOptions(),
	);

	const notifications = data?.pages.flatMap((p) => p.notifications) ?? [];
	const hasRead = notifications.some((n) => n.readAt !== null);

	const markReadMutation = useMutation({
		mutationFn: (input: { ids?: number[]; all?: boolean }) =>
			markNotificationsRead({ data: input }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["notifications"] });
			void queryClient.invalidateQueries({ queryKey: ["notificationsUnreadCount"] });
		},
	});

	const clearReadMutation = useMutation({
		mutationFn: () => clearReadNotifications(),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["notifications"] });
			toast.add({ type: "success", title: m.notifications_cleared_toast() });
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.notifications_clear_failed_toast(),
			});
		},
	});

	if (isLoading) {
		return (
			<div className="py-8 text-center text-xs text-muted-foreground">
				{m.notifications_loading()}
			</div>
		);
	}

	if (notifications.length === 0) {
		return (
			<div className="flex flex-col items-center gap-2 py-8 text-center">
				<span
					className="iconify size-6 text-muted-foreground lucide--bell-off"
					aria-hidden="true"
				/>
				<p className="text-xs text-muted-foreground">{m.notifications_empty()}</p>
				<p className="max-w-xs text-xs text-muted-foreground">
					{m.notifications_empty_hint()}
				</p>
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="mt-1 h-7 text-xs"
					onClick={onOpenSettings}
				>
					{m.notifications_configure_push()}
				</Button>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-end gap-1.5">
				{unreadCount > 0 && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={markReadMutation.isPending}
						onClick={() => markReadMutation.mutate({ all: true })}
						className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						{m.notifications_mark_all_read()}
					</Button>
				)}
				{hasRead && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={clearReadMutation.isPending}
						onClick={() => clearReadMutation.mutate()}
						className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						{m.notifications_clear_read()}
					</Button>
				)}
			</div>

			<ul className="flex max-h-[55vh] flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
				{notifications.map((item) => {
					const isUnread = item.readAt === null;
					const { iso, label } = formatDateDisplay(item.createdAt);

					return (
						<li key={item.id}>
							<button
								type="button"
								onClick={() => {
									if (isUnread) {
										markReadMutation.mutate({ ids: [item.id] });
									}
									onClose();
									void router.navigate({ href: item.url });
								}}
								className={cn(
									"flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
									isUnread && "bg-accent/25",
								)}
							>
								<span
									className={cn(
										"iconify mt-0.5 size-3.5 shrink-0",
										getNotificationIcon(item.kind),
										isUnread ? "text-foreground" : "text-muted-foreground",
									)}
									aria-hidden="true"
								/>
								<div className="min-w-0 flex-1 space-y-0.5">
									<div className="flex items-center justify-between gap-2">
										<span
											className={cn(
												"truncate text-xs",
												isUnread
													? "font-medium text-foreground"
													: "text-foreground/80",
											)}
										>
											{item.title}
										</span>
										<time
											dateTime={iso}
											className="shrink-0 text-[11px] text-muted-foreground"
										>
											{label}
										</time>
									</div>
									<p className="line-clamp-2 text-xs text-muted-foreground">
										{item.body}
									</p>
								</div>
								{isUnread && (
									<span
										aria-label="Unread"
										className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
									/>
								)}
							</button>
						</li>
					);
				})}
			</ul>

			{hasNextPage && (
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={isFetchingNextPage}
					onClick={() => void fetchNextPage()}
					className="h-7 text-xs"
				>
					{isFetchingNextPage ? "Loading..." : "Load older"}
				</Button>
			)}
		</div>
	);
}

function NotificationsSettingsTab({ onClose }: { onClose: () => void }) {
	const queryClient = useQueryClient();
	const { data: settings, isLoading } = useQuery(notificationSettingsQueryOptions());

	const push = usePushNotifications({
		pushConfigured: settings?.pushConfigured ?? false,
		vapidPublicKey: settings?.vapidPublicKey ?? null,
		serverEndpoints: settings?.subscriptions.map((s) => s.endpoint) ?? [],
	});

	const prefMutation = useMutation({
		mutationFn: (next: {
			pushEnabled: boolean;
			collectionReleases: boolean;
			uploadRequestFulfilled: boolean;
			submissionReviewed: boolean;
		}) => updateNotificationPreferences({ data: next }),
		onSuccess: (saved) => {
			queryClient.setQueryData(["notificationSettings"], (prev: typeof settings) =>
				prev ? { ...prev, preferences: saved } : prev,
			);
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to save preferences",
			});
		},
	});

	const testPushMutation = useMutation({
		mutationFn: (endpoint: string) => sendTestPushNotification({ data: { endpoint } }),
		onSuccess: () => {
			toast.add({ type: "success", title: "Test notification sent" });
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to send test notification",
			});
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		},
	});

	const removeDeviceMutation = useMutation({
		mutationFn: (id: number) => deletePushSubscription({ data: { id } }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
			toast.add({ type: "success", title: "Removed device subscription" });
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to remove device",
			});
		},
	});

	if (isLoading || !settings) {
		return (
			<div className="py-8 text-center text-xs text-muted-foreground">
				Loading settings...
			</div>
		);
	}

	const prefs = settings.preferences;
	const updatePref = (patch: Partial<typeof prefs>) => {
		prefMutation.mutate({ ...prefs, ...patch });
	};

	const handleToggleDevicePush = async () => {
		try {
			if (push.isSubscribed) {
				await push.unsubscribe();
				toast.add({ type: "success", title: "Push notifications disabled on this device" });
			} else {
				await push.subscribe();
				toast.add({ type: "success", title: "Push notifications enabled on this device" });
			}
		} catch (err) {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Could not update push subscription",
			});
		}
	};

	return (
		<div className="flex max-h-[62vh] flex-col gap-4 overflow-y-auto pr-0.5">
			<section className="space-y-2 rounded-md border border-border p-3">
				<div className="flex items-center justify-between gap-2">
					<div>
						<h3 className="text-xs font-medium text-foreground">
							Web Push on this device
						</h3>
						<p className="text-[11px] text-muted-foreground">
							Receive OS notifications even when this tab is closed.
						</p>
					</div>

					{push.supportState === "ready" && push.permission !== "denied" && (
						<Button
							type="button"
							size="sm"
							variant={push.isSubscribed ? "outline" : "default"}
							disabled={push.busy}
							onClick={() => void handleToggleDevicePush()}
							className="h-7 shrink-0 text-xs"
						>
							{push.busy ? "Working..." : push.isSubscribed ? "Disable" : "Enable"}
						</Button>
					)}
				</div>

				{push.supportState === "unconfigured" && (
					<p className="text-[11px] text-muted-foreground">
						Web Push VAPID keys are not configured on this server yet. In-app
						notifications will still appear in your inbox.
					</p>
				)}

				{push.supportState === "ios-install-required" && (
					<p className="rounded bg-accent/50 p-2 text-[11px] text-muted-foreground">
						On iOS and iPadOS, tap <strong className="text-foreground">Share</strong> →{" "}
						<strong className="text-foreground">Add to Home Screen</strong>, then open
						Doujin Cafe Indexer from your Home Screen to enable push notifications.
					</p>
				)}

				{push.supportState === "unsupported" && (
					<p className="text-[11px] text-muted-foreground">
						This browser does not support Web Push notifications.
					</p>
				)}

				{push.supportState === "ready" && push.permission === "denied" && (
					<p className="rounded bg-destructive/10 p-2 text-[11px] text-destructive">
						Notifications are blocked for this site. Re-enable them in your browser site
						settings, then reload this page.
					</p>
				)}

				{push.supportState === "ready" && push.isSubscribed && push.currentEndpoint && (
					<div className="flex items-center justify-between gap-2 border-t border-border pt-2">
						<span className="text-[11px] text-muted-foreground">
							Status: <span className="text-foreground">Active on this device</span>
						</span>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={testPushMutation.isPending}
							onClick={() => testPushMutation.mutate(push.currentEndpoint!)}
							className="h-6 px-2 text-[11px]"
						>
							{testPushMutation.isPending ? "Sending..." : "Send test"}
						</Button>
					</div>
				)}
			</section>

			<section className="space-y-2.5">
				<div className="flex items-center justify-between">
					<h3 className="text-xs font-medium text-foreground">Preferences</h3>
					<Link
						to="/"
						search={{ favoritesOnly: true }}
						onClick={onClose}
						className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
					>
						{settings.favoriteCount} favorited{" "}
						{settings.favoriteCount === 1 ? "circle" : "circles"}
					</Link>
				</div>

				<div className="space-y-2 rounded-md border border-border p-3">
					<label className="flex cursor-pointer items-start gap-2.5">
						<Checkbox
							checked={prefs.pushEnabled}
							disabled={prefMutation.isPending}
							onCheckedChange={(checked) =>
								updatePref({ pushEnabled: Boolean(checked) })
							}
							className="mt-0.5"
						/>
						<span className="space-y-0.5">
							<span className="block text-xs text-foreground">
								Deliver browser push notifications
							</span>
							<span className="block text-[11px] text-muted-foreground">
								Uncheck to pause push alerts across all devices while keeping your
								in-app inbox.
							</span>
						</span>
					</label>

					<label className="flex cursor-pointer items-start gap-2.5">
						<Checkbox
							checked={prefs.collectionReleases}
							disabled={prefMutation.isPending}
							onCheckedChange={(checked) =>
								updatePref({ collectionReleases: Boolean(checked) })
							}
							className="mt-0.5"
						/>
						<span className="space-y-0.5">
							<span className="block text-xs text-foreground">
								Favorited collection circle releases
							</span>
							<span className="block text-[11px] text-muted-foreground">
								Notify when new releases are indexed for circles you starred.
							</span>
						</span>
					</label>

					<label className="flex cursor-pointer items-start gap-2.5">
						<Checkbox
							checked={prefs.uploadRequestFulfilled}
							disabled={prefMutation.isPending}
							onCheckedChange={(checked) =>
								updatePref({ uploadRequestFulfilled: Boolean(checked) })
							}
							className="mt-0.5"
						/>
						<span className="space-y-0.5">
							<span className="block text-xs text-foreground">
								Upload request fulfilled
							</span>
							<span className="block text-[11px] text-muted-foreground">
								Notify when one of your open upload requests is fulfilled.
							</span>
						</span>
					</label>

					<label className="flex cursor-pointer items-start gap-2.5">
						<Checkbox
							checked={prefs.submissionReviewed}
							disabled={prefMutation.isPending}
							onCheckedChange={(checked) =>
								updatePref({ submissionReviewed: Boolean(checked) })
							}
							className="mt-0.5"
						/>
						<span className="space-y-0.5">
							<span className="block text-xs text-foreground">
								Submission reviewed
							</span>
							<span className="block text-[11px] text-muted-foreground">
								Notify when your shared release submission is approved or rejected.
							</span>
						</span>
					</label>
				</div>
			</section>

			{settings.subscriptions.length > 0 && (
				<section className="space-y-2">
					<h3 className="text-xs font-medium text-foreground">
						Subscribed devices ({settings.subscriptions.length})
					</h3>
					<ul className="divide-y divide-border rounded-md border border-border">
						{settings.subscriptions.map((sub) => {
							const isCurrent = sub.endpoint === push.currentEndpoint;
							const dateInfo = formatDateDisplay(sub.lastSuccessAt ?? sub.createdAt);
							return (
								<li
									key={sub.id}
									className="flex items-center justify-between gap-2 px-3 py-2"
								>
									<div className="min-w-0">
										<p className="truncate text-xs text-foreground">
											{sub.userAgent || "Browser"}
											{isCurrent && (
												<span className="ml-1.5 text-[11px] text-muted-foreground">
													(This device)
												</span>
											)}
										</p>
										<p className="text-[11px] text-muted-foreground">
											{sub.lastSuccessAt ? "Last delivered " : "Added "}
											{dateInfo.label}
										</p>
									</div>
									<Button
										type="button"
										size="icon-sm"
										variant="ghost"
										aria-label="Remove device"
										title="Remove device"
										disabled={removeDeviceMutation.isPending}
										onClick={() => {
											if (isCurrent) {
												void push.unsubscribe();
											} else {
												removeDeviceMutation.mutate(sub.id);
											}
										}}
									>
										<span
											className="iconify size-3.5 text-muted-foreground lucide--trash-2"
											aria-hidden="true"
										/>
									</Button>
								</li>
							);
						})}
					</ul>
				</section>
			)}
		</div>
	);
}
