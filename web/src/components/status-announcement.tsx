import { Form } from "@base-ui/react/form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LucideAlertTriangle, LucideInfo, LucideMegaphone, LucideOctagonAlert } from "lucide-react";
import { useId, useState } from "react";
import * as z from "zod/mini";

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

import { STATUS_ANNOUNCEMENT_SEVERITY_ITEMS } from "@/utils/grammar";
import { cn } from "@/utils/index";

import type { StatusAnnouncementSeverity } from "@/types/meta";

const SEVERITY_STYLES: Record<
	StatusAnnouncementSeverity,
	{ container: string; icon: typeof LucideInfo }
> = {
	info: {
		container: "border-border bg-card text-foreground",
		icon: LucideInfo,
	},
	warning: {
		container: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
		icon: LucideAlertTriangle,
	},
	outage: {
		container: "border-destructive/40 bg-destructive/10 text-destructive",
		icon: LucideOctagonAlert,
	},
};

export function StatusAnnouncementBanner({ className }: { className?: string }) {
	const { data } = useQuery(statusAnnouncementQueryOptions());

	if (!data) return null;

	const { container, icon: Icon } = SEVERITY_STYLES[data.severity];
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
			<Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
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
				size="sm"
				variant="ghost"
				onClick={() => setOpen(true)}
				className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
			>
				<LucideMegaphone className="size-3.5" aria-hidden="true" />
				<span>Announcement</span>
			</Button>

			<StatusAnnouncementDialog open={open} onClose={() => setOpen(false)} />
		</>
	);
}

type FieldErrors = Partial<
	Record<keyof z.infer<typeof setStatusAnnouncementInput>, string[] | undefined>
>;

function StatusAnnouncementDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const queryClient = useQueryClient();
	const { data: current } = useQuery(statusAnnouncementQueryOptions());
	const severityId = useId();
	const messageId = useId();

	const [message, setMessage] = useState("");
	const [severity, setSeverity] = useState<StatusAnnouncementSeverity>("info");
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
	const [prevOpen, setPrevOpen] = useState(false);

	if (open !== prevOpen) {
		setPrevOpen(open);
		if (open) {
			setMessage(current?.message ?? "");
			setSeverity(current?.severity ?? "info");
			setFieldErrors({});
		}
	}

	const mutation = useMutation({
		mutationFn: async (input: z.infer<typeof setStatusAnnouncementInput>) =>
			setStatusAnnouncement({ data: input }),
		onSuccess: async (saved) => {
			await queryClient.invalidateQueries({ queryKey: ["statusAnnouncement"] });
			toast.add({
				type: "success",
				title: saved ? "Updated status announcement" : "Cleared status announcement",
			});
			onClose();
		},
		onError: (err) => {
			setFieldErrors({
				message: [err instanceof Error ? err.message : "Failed to update announcement."],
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
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Status announcement</DialogTitle>
					<DialogDescription>
						Display a site-wide banner on main pages and the login screen. Leave empty
						or clear to hide.
					</DialogDescription>
				</DialogHeader>

				<Form
					errors={fieldErrors}
					onFormSubmit={handleSubmit}
					className="flex flex-col gap-3"
				>
					<Field name="severity">
						<FieldLabel htmlFor={severityId}>Severity</FieldLabel>
						<Select<StatusAnnouncementSeverity>
							name="severity"
							items={STATUS_ANNOUNCEMENT_SEVERITY_ITEMS}
							value={severity}
							onValueChange={(value) => {
								if (value !== null) setSeverity(value);
							}}
						>
							<SelectTrigger id={severityId} className="w-full">
								<SelectValue placeholder="Select severity" />
							</SelectTrigger>
							<SelectContent alignItemWithTrigger={false}>
								<SelectGroup>
									{STATUS_ANNOUNCEMENT_SEVERITY_ITEMS.map((item) => (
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
						<FieldLabel htmlFor={messageId}>Message</FieldLabel>
						<Textarea
							id={messageId}
							name="message"
							value={message}
							onChange={(e) => setMessage(e.target.value)}
							placeholder="e.g. Scheduled maintenance at 02:00 UTC."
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
								Clear
							</Button>
						)}
						<div className="flex-1" />
						<Button
							type="button"
							variant="outline"
							disabled={mutation.isPending}
							onClick={onClose}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={mutation.isPending}>
							{mutation.isPending ? "Saving..." : "Save"}
						</Button>
					</DialogFooter>
				</Form>
			</DialogContent>
		</Dialog>
	);
}
