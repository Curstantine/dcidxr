import { Form } from "@base-ui/react/form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { useId, useState } from "react";
import * as z from "zod/mini";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { Field, FieldError, FieldLabel } from "@/components/field";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { Textarea } from "@/components/textarea";
import { toast } from "@/components/toast";

import {
	setStatusAnnouncement,
	setStatusAnnouncementInput,
	statusAnnouncementQueryOptions,
} from "@/queries/meta";

import { getStatusAnnouncementSeverityItems } from "@/utils/grammar";

import type { StatusAnnouncementSeverity } from "@/types/meta";

const SEVERITY_STYLES: Record<StatusAnnouncementSeverity, { container: string; icon: string }> = {
	info: {
		container: "border-border bg-card text-foreground",
		icon: "lucide--info",
	},
	warning: {
		container: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
		icon: "lucide--triangle-alert",
	},
	outage: {
		container: "border-destructive/40 bg-destructive/10 text-destructive",
		icon: "lucide--octagon-alert",
	},
};

export function StatusAnnouncementBanner({ className }: { className?: string }) {
	const { data } = useQuery(statusAnnouncementQueryOptions());

	if (!data) return null;

	const { container, icon } = SEVERITY_STYLES[data.severity];
	const isOutage = data.severity === "outage";

	return (
		<div
			role={isOutage ? "alert" : "status"}
			aria-live={isOutage ? "assertive" : "polite"}
			className={cn(
				"flex items-start gap-2 rounded-md border px-3 py-2 text-xs leading-relaxed",
				container,
				className,
			)}
		>
			<span className={cn("iconify mt-0.5 size-3.5 shrink-0", icon)} aria-hidden="true" />
			<p className="min-w-0 flex-1 whitespace-pre-wrap">{data.message}</p>
		</div>
	);
}

export function StatusAnnouncementTrigger() {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button
				type="button"
				size="icon-sm"
				variant="ghost"
				aria-label={m.announcement_label()}
				title={m.announcement_label()}
				onClick={() => setOpen(true)}
			>
				<span className="iconify size-3.5 lucide--megaphone" aria-hidden="true" />
			</Button>

			{open && <StatusAnnouncementDialog open={open} onClose={() => setOpen(false)} />}
		</>
	);
}

type FieldErrors = Partial<
	Record<keyof z.infer<typeof setStatusAnnouncementInput>, string[] | undefined>
>;

function StatusAnnouncementDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const { data: current } = useQuery(statusAnnouncementQueryOptions());

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.announcement_dialog_title()}</DialogTitle>
					<DialogDescription>{m.announcement_dialog_description()}</DialogDescription>
				</DialogHeader>

				<StatusAnnouncementFormInner
					key={`${current?.message ?? ""}:${current?.severity ?? "info"}`}
					current={current ?? null}
					onClose={onClose}
				/>
			</DialogContent>
		</Dialog>
	);
}

function StatusAnnouncementFormInner({
	current,
	onClose,
}: {
	current: { message: string; severity: StatusAnnouncementSeverity } | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const severityId = useId();
	const messageId = useId();

	const [message, setMessage] = useState(current?.message ?? "");
	const [severity, setSeverity] = useState<StatusAnnouncementSeverity>(
		current?.severity ?? "info",
	);
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

	const mutation = useMutation({
		mutationFn: async (input: z.infer<typeof setStatusAnnouncementInput>) =>
			setStatusAnnouncement({ data: input }),
		onSuccess: (saved) => {
			queryClient.setQueryData(["statusAnnouncement"], saved);
			toast.add({
				type: "success",
				title: saved ? m.announcement_updated_toast() : m.announcement_cleared_toast(),
			});
			onClose();
		},
		onError: (err) => {
			setFieldErrors({
				message: [err instanceof Error ? err.message : m.announcement_update_error()],
			});
		},
	});

	const handleSubmit = () => {
		const parsed = setStatusAnnouncementInput.safeParse({ message, severity });
		if (!parsed.success) {
			setFieldErrors(z.flattenError(parsed.error).fieldErrors);
			return;
		}
		setFieldErrors({});
		mutation.mutate(parsed.data);
	};

	const handleClear = () => {
		setFieldErrors({});
		mutation.mutate({ message: "", severity: "info" });
	};

	return (
		<Form errors={fieldErrors} onFormSubmit={handleSubmit} className="flex flex-col gap-3">
			<Field name="severity">
				<FieldLabel htmlFor={severityId}>{m.announcement_severity_label()}</FieldLabel>
				<Select<StatusAnnouncementSeverity>
					name="severity"
					items={getStatusAnnouncementSeverityItems()}
					value={severity}
					onValueChange={(value) => {
						if (value !== null) setSeverity(value);
					}}
				>
					<SelectTrigger id={severityId} className="w-full">
						<SelectValue placeholder={m.announcement_severity_placeholder()} />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false}>
						<SelectGroup>
							{getStatusAnnouncementSeverityItems().map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
				<FieldError />
			</Field>

			<Field name="message">
				<FieldLabel htmlFor={messageId}>{m.announcement_message_label()}</FieldLabel>
				<Textarea
					id={messageId}
					name="message"
					value={message}
					onChange={(e) => setMessage(e.target.value)}
					placeholder={m.announcement_message_placeholder()}
					maxLength={500}
					rows={3}
				/>
				<FieldError />
			</Field>

			<DialogFooter>
				{current && (
					<Button
						type="button"
						variant="destructive"
						disabled={mutation.isPending}
						onClick={handleClear}
					>
						{m.common_clear()}
					</Button>
				)}
				<div className="flex-1" />
				<Button
					type="button"
					variant="outline"
					disabled={mutation.isPending}
					onClick={onClose}
				>
					{m.common_cancel()}
				</Button>
				<Button type="submit" disabled={mutation.isPending}>
					{mutation.isPending ? m.common_saving() : m.common_save()}
				</Button>
			</DialogFooter>
		</Form>
	);
}
