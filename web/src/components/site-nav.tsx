import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	horizontalListSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { authClient } from "@/auth/client";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { GlobalSearchTrigger } from "@/components/global-search";
import { NotificationCenterTrigger } from "@/components/notifications/notification-center";
import { StatusAnnouncementTrigger } from "@/components/status-announcement";

import { pendingSubmissionsCountQueryOptions } from "@/queries/submissions";

import {
	applyNavOrder,
	getNavOrderSnapshot,
	getServerNavOrderSnapshot,
	parseNavOrder,
	saveNavOrder,
	subscribeNavOrder,
} from "@/utils/nav-order";

import { unregisterCurrentDevicePushOnLogout } from "@/hooks/use-push-notifications";

export type SiteNavCurrent =
	| "index"
	| "missing"
	| "upload"
	| "ost"
	| "misc"
	| "requests"
	| "changelog"
	| "submissions"
	| "users";

type SiteNavProps = {
	current?: SiteNavCurrent;
	title: ReactNode;
	isAdmin?: boolean;
	canAccessCollections?: boolean;
};

type NavItem = {
	key: SiteNavCurrent;
	to:
		| "/"
		| "/missing"
		| "/upload"
		| "/ost"
		| "/misc"
		| "/requests"
		| "/changelog"
		| "/submissions"
		| "/users";
	label: string;
};

type HelpRoute =
	| "/help/collections"
	| "/help/missing"
	| "/help/sharing"
	| "/help/requests"
	| "/help/changelog";

const HELP_ROUTE_BY_CURRENT: Partial<Record<SiteNavCurrent, HelpRoute>> = {
	index: "/help/collections",
	missing: "/help/missing",
	upload: "/help/sharing",
	ost: "/help/sharing",
	misc: "/help/sharing",
	requests: "/help/requests",
	changelog: "/help/changelog",
};

function getBaseNavItems(canAccessCollections: boolean): readonly NavItem[] {
	const items: NavItem[] = [];
	if (canAccessCollections) {
		items.push(
			{ key: "index", to: "/", label: m.nav_collections() },
			{ key: "missing", to: "/missing", label: m.nav_missing() },
			{ key: "changelog", to: "/changelog", label: m.nav_changelog() },
		);
	}
	items.push(
		{ key: "upload", to: "/upload", label: m.nav_upload() },
		{ key: "ost", to: "/ost", label: m.nav_ost() },
		{ key: "misc", to: "/misc", label: m.nav_misc() },
		{ key: "requests", to: "/requests", label: m.nav_requests() },
		{ key: "submissions", to: "/submissions", label: m.nav_submissions() },
	);
	return items;
}

function SortableNavItem({
	item,
	current,
	isAdmin,
	pendingCount,
	onNavigate,
	shouldSuppressClick,
}: {
	item: NavItem;
	current?: SiteNavCurrent;
	isAdmin?: boolean;
	pendingCount?: number;
	onNavigate: () => void;
	shouldSuppressClick: () => boolean;
}) {
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: item.key,
	});
	const { role: _role, tabIndex: _tabIndex, ...sortableAttributes } = attributes;

	return (
		<li
			ref={setNodeRef}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			className={cn("shrink-0 whitespace-nowrap", isDragging && "relative z-10 opacity-80")}
			{...sortableAttributes}
			{...listeners}
		>
			<Link
				to={item.to}
				draggable={false}
				aria-current={current === item.key ? "page" : undefined}
				onClick={(e) => {
					if (shouldSuppressClick()) {
						e.preventDefault();
						return;
					}
					onNavigate();
				}}
				className={cn(
					"flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring sm:py-0.5 aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:-outline-offset-2 forced-colors:aria-[current=page]:outline-[Highlight]",
					current !== item.key && "text-muted-foreground hover:text-foreground",
				)}
			>
				<span>{item.label}</span>
				{item.key === "submissions" && isAdmin && (pendingCount ?? 0) > 0 && (
					<span className="text-muted-foreground">
						[{(pendingCount ?? 0) > 99 ? "99+" : pendingCount}]
					</span>
				)}
			</Link>
		</li>
	);
}

export function SiteNav({ current, title, isAdmin, canAccessCollections = false }: SiteNavProps) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const { data: pendingCount } = useQuery({
		...pendingSubmissionsCountQueryOptions(),
		enabled: Boolean(isAdmin),
	});
	const menuId = useId();
	const dndId = useId();
	const headerRef = useRef<HTMLElement>(null);
	const navRef = useRef<HTMLElement>(null);
	const menuRef = useRef<HTMLUListElement>(null);
	const [isWide, setIsWide] = useState(false);
	const [fallbackOpen, setFallbackOpen] = useState(false);
	const orderRaw = useSyncExternalStore(
		subscribeNavOrder,
		getNavOrderSnapshot,
		getServerNavOrderSnapshot,
	);
	const order = parseNavOrder(orderRaw);
	const justDraggedRef = useRef(false);
	const dragResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	useEffect(() => {
		return () => {
			if (dragResetTimerRef.current !== null) {
				clearTimeout(dragResetTimerRef.current);
			}
		};
	}, []);

	useEffect(() => {
		const header = headerRef.current;
		const nav = navRef.current;
		const menu = menuRef.current;
		if (!header || !nav || !menu) return;

		const supportsPopover = Object.hasOwn(HTMLElement.prototype, "popover");
		let lastCollapsedWidth = 0;
		let currentlyWide = false;
		let rafId = 0;

		const syncLayout = (forceMeasure: boolean) => {
			const navWidth = nav.clientWidth;
			if (!forceMeasure && !currentlyWide && navWidth <= lastCollapsedWidth) {
				return;
			}

			const wasOpen = supportsPopover && menu.matches(":popover-open");
			header.classList.add("is-measuring");
			menu.removeAttribute("popover");
			header.classList.add("is-wide");

			const fits = nav.scrollWidth <= nav.clientWidth;

			if (fits) {
				currentlyWide = true;
				setIsWide(true);
				setFallbackOpen(false);
			} else {
				currentlyWide = false;
				lastCollapsedWidth = navWidth;
				header.classList.remove("is-wide");
				menu.setAttribute("popover", "auto");
				setIsWide(false);
				if (wasOpen) {
					try {
						menu.showPopover();
					} catch {
						// ignore if already open or unsupported
					}
				}
			}

			cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(() => {
				header.classList.remove("is-measuring");
			});
		};

		syncLayout(true);

		const observer = new ResizeObserver(() => {
			syncLayout(currentlyWide);
		});
		observer.observe(nav);
		observer.observe(menu);

		return () => {
			cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [isAdmin, canAccessCollections]);

	const baseItems = getBaseNavItems(canAccessCollections);
	const defaultItems: readonly NavItem[] = isAdmin
		? [...baseItems, { key: "users", to: "/users", label: m.nav_users() }]
		: baseItems;
	const items = applyNavOrder(defaultItems, order);

	const handleDragEnd = ({ active, over }: DragEndEvent) => {
		justDraggedRef.current = true;
		if (dragResetTimerRef.current !== null) {
			clearTimeout(dragResetTimerRef.current);
		}
		dragResetTimerRef.current = setTimeout(() => {
			dragResetTimerRef.current = null;
			justDraggedRef.current = false;
		}, 0);
		if (!over || active.id === over.id) return;
		const keys = items.map((i) => i.key as string);
		const next = arrayMove(
			keys,
			keys.indexOf(String(active.id)),
			keys.indexOf(String(over.id)),
		);
		saveNavOrder(next);
	};

	const closeMenu = () => {
		setFallbackOpen(false);
		const menu = menuRef.current;
		if (menu && typeof menu.hidePopover === "function" && menu.matches(":popover-open")) {
			try {
				menu.hidePopover();
			} catch {
				// ignore
			}
		}
	};

	const handleMenuToggleClick = () => {
		if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
			setFallbackOpen((prev) => !prev);
		}
	};

	const helpTo = current ? HELP_ROUTE_BY_CURRENT[current] : undefined;

	return (
		<header
			ref={headerRef}
			className={cn(
				"group/header sticky top-0 z-50 h-18 bg-background text-sm [&.is-measuring_*]:transition-none!",
				isWide && "is-wide",
			)}
		>
			<div className="flex h-10 items-center justify-between gap-2 py-1.5">
				<div className="flex flex-1 items-center">
					{helpTo && (
						<Button
							size="icon-sm"
							variant="ghost"
							nativeButton={false}
							aria-label={m.nav_help()}
							title={m.nav_help()}
							render={<Link to={helpTo} />}
							className="-ml-1.5 text-muted-foreground hover:text-foreground"
						>
							<span
								className="iconify size-3.5 lucide--circle-help"
								aria-hidden="true"
							/>
						</Button>
					)}
				</div>

				<h1 className="truncate text-sm font-normal">{title}</h1>

				<div className="flex flex-1 items-center justify-end gap-1">
					<GlobalSearchTrigger canAccessCollections={canAccessCollections} />
					<NotificationCenterTrigger canAccessCollections={canAccessCollections} />
					{isAdmin && <StatusAnnouncementTrigger />}
					<Button
						type="button"
						size="icon-sm"
						variant="ghost"
						aria-label={m.nav_logout()}
						onClick={async () => {
							await unregisterCurrentDevicePushOnLogout();
							await authClient.signOut();
							queryClient.removeQueries({ queryKey: ["session"] });
							queryClient.removeQueries({ queryKey: ["notifications"] });
							queryClient.removeQueries({ queryKey: ["notificationsUnreadCount"] });
							queryClient.removeQueries({ queryKey: ["notificationSettings"] });
							router.navigate({ to: "/auth/login" });
						}}
					>
						<span className="iconify size-3.5 lucide--log-out" aria-hidden="true" />
					</Button>
				</div>
			</div>

			<nav
				ref={navRef}
				className="flex h-8 items-center overflow-hidden border-b border-border/60"
				aria-label={m.nav_primary_aria()}
			>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					aria-controls={menuId}
					popoverTarget={menuId}
					popoverTargetAction="toggle"
					onClick={handleMenuToggleClick}
					className="-ml-1.5 gap-1 px-1.5 text-xs text-muted-foreground [anchor-name:--menu-button] group-[.is-wide]/header:hidden hover:text-foreground"
				>
					<span className="iconify size-3.5 lucide--menu" aria-hidden="true" />
					<span>{m.common_menu()}</span>
				</Button>
				<ul
					id={menuId}
					ref={menuRef}
					popover="auto"
					data-fallback-open={!isWide && fallbackOpen ? "true" : undefined}
					className="fixed inset-auto start-2 [inset-block-start:4.5rem] mt-1 overflow-auto rounded-md border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_8px_24px_oklch(0_0_0/20%)] [block-size:fit-content] [inline-size:min(80dvw,14rem)] [max-block-size:calc(100dvh-4rem)] [max-inline-size:calc(100dvw-1rem)] group-[.is-wide]/header:static group-[.is-wide]/header:m-0 group-[.is-wide]/header:flex group-[.is-wide]/header:items-center group-[.is-wide]/header:gap-1 group-[.is-wide]/header:overflow-visible group-[.is-wide]/header:rounded-none group-[.is-wide]/header:border-0 group-[.is-wide]/header:bg-transparent group-[.is-wide]/header:p-0 group-[.is-wide]/header:text-inherit group-[.is-wide]/header:shadow-none group-[.is-wide]/header:[block-size:auto] group-[.is-wide]/header:[inline-size:auto] group-[.is-wide]/header:[max-block-size:none] group-[.is-wide]/header:[max-inline-size:none] group-[.is-wide]/header:backdrop:hidden group-[:not(.is-wide)]/header:data-[fallback-open=true]:block supports-[anchor-name:--a]:[inset-block-start:anchor(--menu-button_bottom)] group-[:not(.is-wide)]/header:[&:not([popover])]:hidden"
				>
					<DndContext
						id={dndId}
						sensors={sensors}
						collisionDetection={closestCenter}
						onDragEnd={handleDragEnd}
					>
						<SortableContext
							items={items.map((i) => i.key)}
							strategy={
								isWide ? horizontalListSortingStrategy : verticalListSortingStrategy
							}
						>
							{items.map((item) => (
								<SortableNavItem
									key={item.key}
									item={item}
									current={current}
									isAdmin={isAdmin}
									pendingCount={pendingCount}
									onNavigate={closeMenu}
									shouldSuppressClick={() => justDraggedRef.current}
								/>
							))}
						</SortableContext>
					</DndContext>
				</ul>
			</nav>
		</header>
	);
}
