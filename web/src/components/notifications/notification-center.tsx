import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { type KeyboardEvent as ReactKeyboardEvent, useId, useState } from "react";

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
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/empty";
import { Switch } from "@/components/switch";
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
import { renderRichMessage } from "@/utils/rich-text";

import { useNotificationSync, usePushNotifications } from "@/hooks/use-push-notifications";

export function NotificationCenterTrigger({
	canAccessCollections = false,
}: {
	canAccessCollections?: boolean;
}) {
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
					canAccessCollections={canAccessCollections}
					onClose={() => setOpen(false)}
				/>
			)}
		</>
	);
}

type DialogTab = "inbox" | "settings";

const DIALOG_TABS: readonly DialogTab[] = ["inbox", "settings"];

function NotificationCenterDialog({
	open,
	unreadCount,
	canAccessCollections,
	onClose,
}: {
	open: boolean;
	unreadCount: number;
	canAccessCollections: boolean;
	onClose: () => void;
}) {
	const [tab, setTab] = useState<DialogTab>("inbox");

	const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | null = null;
		if (e.key === "ArrowRight") nextIndex = (index + 1) % DIALOG_TABS.length;
		else if (e.key === "ArrowLeft")
			nextIndex = (index - 1 + DIALOG_TABS.length) % DIALOG_TABS.length;
		else if (e.key === "Home") nextIndex = 0;
		else if (e.key === "End") nextIndex = DIALOG_TABS.length - 1;
		if (nextIndex === null) return;
		e.preventDefault();
		setTab(DIALOG_TABS[nextIndex]);
		e.currentTarget.parentElement
			?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
			[nextIndex]?.focus();
	};

	const tabs: Array<{ key: DialogTab; label: string; icon: string; count?: number }> = [
		{
			key: "inbox",
			label: m.notifications_tab_inbox(),
			icon: "lucide--inbox",
			count: unreadCount > 0 ? unreadCount : undefined,
		},
		{
			key: "settings",
			label: m.notifications_tab_settings(),
			icon: "lucide--sliders-horizontal",
		},
	];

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
					className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border"
				>
					{tabs.map((item, idx) => {
						const active = tab === item.key;
						return (
							<button
								key={item.key}
								id={`notifications-tab-${item.key}`}
								type="button"
								role="tab"
								aria-selected={active}
								aria-controls="notifications-tabpanel"
								tabIndex={active ? 0 : -1}
								onClick={() => setTab(item.key)}
								onKeyDown={(e) => handleTabKeyDown(e, idx)}
								className={cn(
									"relative inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
									active
										? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								<span
									className={cn("iconify size-3.5", item.icon)}
									aria-hidden="true"
								/>
								<span>{item.label}</span>
								{item.count !== undefined && (
									<span
										className={cn(
											"text-[11px] font-normal tabular-nums",
											active ? "text-foreground/70" : "text-muted-foreground",
										)}
									>
										[{item.count > 99 ? "99+" : item.count}]
									</span>
								)}
							</button>
						);
					})}
				</div>

				<div
					id="notifications-tabpanel"
					role="tabpanel"
					aria-labelledby={`notifications-tab-${tab}`}
				>
					{tab === "inbox" ? (
						<NotificationsInboxTab
							unreadCount={unreadCount}
							onClose={onClose}
							onOpenSettings={() => setTab("settings")}
						/>
					) : (
						<NotificationsSettingsTab
							canAccessCollections={canAccessCollections}
							onClose={onClose}
						/>
					)}
				</div>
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
			<Empty className="py-8 md:py-8">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<span className="iconify lucide--bell-off" aria-hidden="true" />
					</EmptyMedia>
					<EmptyTitle className="text-xs">{m.notifications_empty()}</EmptyTitle>
					<EmptyDescription className="max-w-xs">
						{m.notifications_empty_hint()}
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 text-xs"
						onClick={onOpenSettings}
					>
						{m.notifications_configure_push()}
					</Button>
				</EmptyContent>
			</Empty>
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
										aria-label={m.notifications_unread_label()}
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
					{isFetchingNextPage ? m.common_loading() : m.notifications_load_older()}
				</Button>
			)}
		</div>
	);
}

function NotificationsSettingsTab({
	canAccessCollections,
	onClose,
}: {
	canAccessCollections: boolean;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const pushHeadingId = useId();
	const pushDescId = useId();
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
				title: err instanceof Error ? err.message : m.notifications_prefs_save_error(),
			});
		},
	});

	const testPushMutation = useMutation({
		mutationFn: (endpoint: string) => sendTestPushNotification({ data: { endpoint } }),
		onSuccess: () => {
			toast.add({ type: "success", title: m.notifications_test_sent() });
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		},
		onError: (err) => {
			if (err instanceof Error && /expired/i.test(err.message)) {
				void push.clearLocalSubscription();
			}
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.notifications_test_send_error(),
			});
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
		},
	});

	const removeDeviceMutation = useMutation({
		mutationFn: (id: number) => deletePushSubscription({ data: { id } }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["notificationSettings"] });
			toast.add({ type: "success", title: m.notifications_device_removed() });
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.notifications_device_remove_error(),
			});
		},
	});

	if (isLoading || !settings) {
		return (
			<div className="py-8 text-center text-xs text-muted-foreground">
				{m.notifications_loading_settings()}
			</div>
		);
	}

	const prefs = settings.preferences;
	const updatePref = (patch: Partial<typeof prefs>) => {
		prefMutation.mutate({ ...prefs, ...patch });
	};

	const handleToggleDevicePush = async (nextEnabled: boolean) => {
		if (nextEnabled === push.isSubscribed) return;
		try {
			if (nextEnabled) {
				await push.subscribe();
				toast.add({ type: "success", title: m.notifications_push_enabled() });
			} else {
				await push.unsubscribe();
				toast.add({ type: "success", title: m.notifications_push_disabled() });
			}
		} catch (err) {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : m.notifications_push_update_error(),
			});
		}
	};

	return (
		<div className="flex max-h-[62vh] flex-col gap-4 overflow-y-auto pr-0.5">
			<section className="space-y-2 rounded-md border border-border p-3">
				<div className="flex items-center justify-between gap-2">
					<div>
						<h3 id={pushHeadingId} className="text-xs font-medium text-foreground">
							{m.notifications_push_heading()}
						</h3>
						<p id={pushDescId} className="text-[11px] text-muted-foreground">
							{m.notifications_push_desc()}
						</p>
					</div>

					{push.supportState === "ready" && push.permission !== "denied" && (
						<Switch
							checked={push.isSubscribed}
							disabled={push.busy}
							aria-labelledby={pushHeadingId}
							aria-describedby={pushDescId}
							onCheckedChange={(checked) => void handleToggleDevicePush(checked)}
						/>
					)}
				</div>

				{push.supportState === "unconfigured" && (
					<p className="text-[11px] text-muted-foreground">
						{m.notifications_push_unconfigured()}
					</p>
				)}

				{push.supportState === "ios-install-required" && (
					<p className="rounded bg-accent/50 p-2 text-[11px] text-muted-foreground">
						{renderRichMessage(m.notifications_push_ios_hint(), {
							strong: (children) => (
								<strong className="text-foreground">{children}</strong>
							),
						})}
					</p>
				)}

				{push.supportState === "unsupported" && (
					<p className="text-[11px] text-muted-foreground">
						{m.notifications_push_unsupported()}
					</p>
				)}

				{push.supportState === "ready" && push.permission === "denied" && (
					<p className="rounded bg-destructive/10 p-2 text-[11px] text-destructive">
						{m.notifications_push_blocked()}
					</p>
				)}

				{push.supportState === "ready" && push.isSubscribed && push.currentEndpoint && (
					<div className="flex items-center justify-between gap-2 border-t border-border pt-2">
						<span className="text-[11px] text-muted-foreground">
							{m.notifications_push_status_label()}{" "}
							<span className="text-foreground">
								{m.notifications_push_status_active()}
							</span>
						</span>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={testPushMutation.isPending}
							onClick={() => testPushMutation.mutate(push.currentEndpoint!)}
							className="h-6 px-2 text-[11px]"
						>
							{testPushMutation.isPending
								? m.notifications_sending()
								: m.notifications_send_test()}
						</Button>
					</div>
				)}
			</section>

			<section className="space-y-2.5">
				<div className="flex items-center justify-between">
					<h3 className="text-xs font-medium text-foreground">
						{m.notifications_preferences_heading()}
					</h3>
					{canAccessCollections && (
						<Link
							to="/"
							search={{ favoritesOnly: true }}
							onClick={onClose}
							className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
						>
							{m.notifications_favorited_circles({ count: settings.favoriteCount })}
						</Link>
					)}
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
								{m.notifications_pref_push_title()}
							</span>
							<span className="block text-[11px] text-muted-foreground">
								{m.notifications_pref_push_desc()}
							</span>
						</span>
					</label>

					{canAccessCollections && (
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
									{m.notifications_pref_collections_title()}
								</span>
								<span className="block text-[11px] text-muted-foreground">
									{m.notifications_pref_collections_desc()}
								</span>
							</span>
						</label>
					)}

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
								{m.notifications_pref_requests_title()}
							</span>
							<span className="block text-[11px] text-muted-foreground">
								{m.notifications_pref_requests_desc()}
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
								{m.notifications_pref_submissions_title()}
							</span>
							<span className="block text-[11px] text-muted-foreground">
								{m.notifications_pref_submissions_desc()}
							</span>
						</span>
					</label>
				</div>
			</section>

			{settings.subscriptions.length > 0 && (
				<section className="space-y-2">
					<h3 className="text-xs font-medium text-foreground">
						{m.notifications_devices_heading({ count: settings.subscriptions.length })}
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
											{sub.userAgent ||
												m.notifications_device_browser_fallback()}
											{isCurrent && (
												<span className="ml-1.5 text-[11px] text-muted-foreground">
													{m.notifications_device_this()}
												</span>
											)}
										</p>
										<p className="text-[11px] text-muted-foreground">
											{sub.lastSuccessAt
												? m.notifications_device_last_delivered({
														date: dateInfo.label,
													})
												: m.notifications_device_added({
														date: dateInfo.label,
													})}
										</p>
									</div>
									<Button
										type="button"
										size="icon-sm"
										variant="ghost"
										aria-label={m.notifications_remove_device()}
										title={m.notifications_remove_device()}
										disabled={removeDeviceMutation.isPending || push.busy}
										onClick={() => {
											if (isCurrent) {
												void handleToggleDevicePush(false);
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
