import { m } from "@/paraglide/messages";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/alert-dialog";

import type { ReactNode } from "react";

type ConfirmActionDialogProps = {
	open: boolean;
	onClose: () => void;
	title: string;
	description: ReactNode;
	confirmLabel: string;
	pendingLabel: string;
	isPending: boolean;
	variant?: "default" | "destructive";
	disabled?: boolean;
	onConfirm: () => void;
};

export function ConfirmActionDialog({
	open,
	onClose,
	title,
	description,
	confirmLabel,
	pendingLabel,
	isPending,
	variant = "default",
	disabled = false,
	onConfirm,
}: ConfirmActionDialogProps) {
	return (
		<AlertDialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>{m.common_cancel()}</AlertDialogCancel>
					<AlertDialogAction
						variant={variant}
						disabled={isPending || disabled}
						onClick={onConfirm}
					>
						{isPending ? pendingLabel : confirmLabel}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
