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
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "cn";
import { useEffect, useId, useRef } from "react";

import { type NavItem, NavItemLink, type SiteNavCurrent } from "@/components/site-nav";

import { saveNavOrder } from "@/utils/nav-order";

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
			<NavItemLink
				item={item}
				current={current}
				isAdmin={isAdmin}
				pendingCount={pendingCount}
				onClick={(e) => {
					if (shouldSuppressClick()) {
						e.preventDefault();
						return;
					}
					onNavigate();
				}}
			/>
		</li>
	);
}

export function SortableNavItems({
	items,
	current,
	isAdmin,
	pendingCount,
	onNavigate,
}: {
	items: readonly NavItem[];
	current?: SiteNavCurrent;
	isAdmin?: boolean;
	pendingCount?: number;
	onNavigate: () => void;
}) {
	const dndId = useId();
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

	return (
		<DndContext
			id={dndId}
			sensors={sensors}
			collisionDetection={closestCenter}
			onDragEnd={handleDragEnd}
		>
			<SortableContext
				items={items.map((i) => i.key)}
				strategy={horizontalListSortingStrategy}
			>
				{items.map((item) => (
					<SortableNavItem
						key={item.key}
						item={item}
						current={current}
						isAdmin={isAdmin}
						pendingCount={pendingCount}
						onNavigate={onNavigate}
						shouldSuppressClick={() => justDraggedRef.current}
					/>
				))}
			</SortableContext>
		</DndContext>
	);
}
