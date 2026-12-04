import { Link } from "@tanstack/react-router";
import { LucidePencil, LucideTrash2, LucideX } from "lucide-react";

import { Button } from "@/components/button";

import type { ReactNode, SubmitEvent } from "react";

import { cn } from "@/utils";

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
					Search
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
	className,
}: {
	message: string;
	clearTo: "/" | "/missing";
	clearSearch: Record<string, unknown>;
	clearLabel: string;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"mt-2 flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-2.5 py-1.5 text-xs",
				className,
			)}
		>
			<span className="text-muted-foreground">{message}</span>
			<Button
				variant="ghost"
				size="sm"
				nativeButton={false}
				render={
					<Link to={clearTo} search={clearSearch as never}>
						<LucideX className="size-3.5" aria-hidden="true" />
						<span>{clearLabel}</span>
					</Link>
				}
			/>
		</div>
	);
}

export function AdminCardActions({
	discordUrl,
	discordTitle = "Open in Discord",
	onEdit,
	editLabel,
	onDelete,
	deleteLabel,
}: {
	discordUrl?: string | null;
	discordTitle?: string;
	onEdit: () => void;
	editLabel: string;
	onDelete: () => void;
	deleteLabel: string;
}) {
	return (
		<>
			{discordUrl && (
				<Button
					variant="ghost"
					size="icon-sm"
					nativeButton={false}
					title={discordTitle}
					aria-label={discordTitle}
					render={
						<a href={discordUrl} target="_blank" rel="noopener noreferrer">
							<span className="icon-[bxl--discord-alt] size-4" aria-hidden="true" />
						</a>
					}
				/>
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				onClick={onEdit}
				aria-label={editLabel}
				title={editLabel}
			>
				<LucidePencil className="size-3.5" aria-hidden="true" />
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				onClick={onDelete}
				aria-label={deleteLabel}
				title={deleteLabel}
				className="text-destructive hover:text-destructive"
			>
				<LucideTrash2 className="size-3.5" aria-hidden="true" />
			</Button>
		</>
	);
}
