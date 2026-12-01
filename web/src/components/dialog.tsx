import { LucideX } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

import { Button } from "@/components/button";

import { cn } from "@/utils/index";

type ModalDialogProps = {
	open: boolean;
	onClose: () => void;
	title: string;
	titleId?: string;
	description?: string;
	closedBy?: "any" | "closerequest";
	children: ReactNode;
	className?: string;
};

export function ModalDialog({
	open,
	onClose,
	title,
	titleId: providedTitleId,
	description,
	closedBy = "closerequest",
	children,
	className,
}: ModalDialogProps) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	const pressedOutsideRef = useRef(false);
	const onCloseRef = useRef(onClose);
	const openRef = useRef(open);
	const generatedTitleId = useId();
	const titleId = providedTitleId ?? generatedTitleId;
	const descriptionId = useId();

	useEffect(() => {
		onCloseRef.current = onClose;
	}, [onClose]);

	useEffect(() => {
		openRef.current = open;
		const dialog = dialogRef.current;
		if (!dialog) return;

		if (open) {
			if (!dialog.open) {
				dialog.showModal();
				dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
			}
		} else if (dialog.open) {
			dialog.close();
		}
	}, [open]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;

		const handleClose = () => {
			dialog.returnValue = "";
			if (openRef.current) {
				onCloseRef.current();
			}
		};

		dialog.addEventListener("close", handleClose);
		return () => dialog.removeEventListener("close", handleClose);
	}, []);

	useEffect(() => {
		if (closedBy !== "any") return;
		if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) {
			return;
		}

		const dialog = dialogRef.current;
		if (!dialog) return;

		const isOutside = (e: PointerEvent | MouseEvent) => {
			const rect = dialog.getBoundingClientRect();
			return (
				e.clientX < rect.left ||
				e.clientX > rect.right ||
				e.clientY < rect.top ||
				e.clientY > rect.bottom
			);
		};

		const handlePointerDown = (e: PointerEvent) => {
			pressedOutsideRef.current = isOutside(e);
		};

		const handleClick = (e: MouseEvent) => {
			if (pressedOutsideRef.current && isOutside(e)) {
				dialog.close();
			}
			pressedOutsideRef.current = false;
		};

		dialog.addEventListener("pointerdown", handlePointerDown);
		dialog.addEventListener("click", handleClick);
		return () => {
			dialog.removeEventListener("pointerdown", handlePointerDown);
			dialog.removeEventListener("click", handleClick);
		};
	}, [closedBy]);

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			aria-describedby={description ? descriptionId : undefined}
			{...({ closedby: closedBy } as Record<string, string>)}
			className={cn(
				"m-auto w-[calc(100%-1rem)] max-w-md rounded-md border border-border bg-background p-4 text-foreground shadow-lg backdrop:bg-black/50 open:flex open:flex-col open:gap-3",
				className,
			)}
		>
			<div className="flex items-start justify-between gap-2">
				<div className="space-y-1">
					<h2 id={titleId} className="text-sm font-medium">
						{title}
					</h2>
					{description && (
						<p id={descriptionId} className="text-xs text-muted-foreground">
							{description}
						</p>
					)}
				</div>
				<Button
					type="button"
					size="icon-sm"
					variant="ghost"
					aria-label="Close"
					onClick={() => dialogRef.current?.close()}
					className="-mt-1 -mr-1 text-muted-foreground hover:text-foreground"
				>
					<LucideX className="size-3.5" aria-hidden="true" />
				</Button>
			</div>
			{children}
		</dialog>
	);
}
