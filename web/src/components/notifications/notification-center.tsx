import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";

import { unreadNotificationCountQueryOptions } from "@/queries/notifications";

import { useNotificationSync } from "@/hooks/use-push-notifications";

const NotificationCenterDialog = lazy(() =>
	import("@/components/notifications/notification-center-dialog").then((mod) => ({
		default: mod.NotificationCenterDialog,
	})),
);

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
				<Suspense fallback={null}>
					<NotificationCenterDialog
						open={open}
						unreadCount={count}
						canAccessCollections={canAccessCollections}
						onClose={() => setOpen(false)}
					/>
				</Suspense>
			)}
		</>
	);
}
