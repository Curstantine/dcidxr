import { Link } from "@tanstack/react-router";
import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/dropdown-menu";

import type { ReactNode, SubmitEvent } from "react";

export function SearchBar({
	onSubmit,
	className,
	children,
}: {
	onSubmit: (e: SubmitEvent<HTMLFormElement>) => void;
	className?: string;
	children: ReactNode;
}) {
	return (
		<search className="sticky top-18 z-50 bg-background pt-1">
			<form onSubmit={onSubmit} className={cn("grid grid-flow-row gap-2", className)}>
				{children}
				<button type="submit" className="sr-only">
					{m.common_search()}
				</button>
			</form>
		</search>
	);
}

export function ActiveFilterBanner({
	message,
	clearTo,
	clearSearch,
	clearLabel,
}: {
	message: string;
	clearTo: "/" | "/missing" | "/upload" | "/ost" | "/misc" | "/requests";
	clearSearch: Record<string, unknown>;
	clearLabel: string;
}) {
	return (
		<div className="mt-2 flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-2.5 py-1.5 text-xs">
			<span className="text-muted-foreground">{message}</span>
			<Button
				variant="ghost"
				size="sm"
				nativeButton={false}
				render={
					<Link to={clearTo} search={clearSearch as never}>
						<span className="iconify size-3.5 lucide--x" aria-hidden="true" />
						<span>{clearLabel}</span>
					</Link>
				}
			/>
		</div>
	);
}

export function AdminCardActions({
	onCopyLinks,
	onEdit,
	editLabel,
	onDelete,
	deleteLabel,
	triggerClassName,
}: {
	onCopyLinks?: () => void;
	onEdit: () => void;
	editLabel: string;
	onDelete: () => void;
	deleteLabel: string;
	triggerClassName?: string;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="outline"
						size="icon-sm"
						aria-label={m.common_actions()}
						title={m.common_actions()}
						className={triggerClassName}
					/>
				}
			>
				<span className="iconify lucide--ellipsis-vertical" aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent>
				{onCopyLinks && (
					<DropdownMenuItem onClick={onCopyLinks} aria-label={m.common_copy_links()}>
						<span className="iconify lucide--copy" aria-hidden="true" />
						<span>{m.common_copy_links()}</span>
					</DropdownMenuItem>
				)}
				<DropdownMenuItem onClick={onEdit} aria-label={editLabel}>
					<span className="iconify lucide--pencil" aria-hidden="true" />
					<span>{m.common_edit()}</span>
				</DropdownMenuItem>
				<DropdownMenuItem variant="destructive" onClick={onDelete} aria-label={deleteLabel}>
					<span className="iconify lucide--trash-2" aria-hidden="true" />
					<span>{m.common_delete()}</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
