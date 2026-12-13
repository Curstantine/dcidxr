import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Button } from "@/components/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { toast } from "@/components/toast";

import {
	createChangeLogEntry,
	createChangeLogInput,
	deleteChangeLogEntry,
	type FetchChangeLogShape,
	updateChangeLogEntry,
	updateChangeLogInput,
} from "@/queries/change-log";
import type { CircleOption } from "@/queries/circle";

import { useAppForm } from "@/integrations/form";
import { fromDateTimeLocalValue, toDateTimeLocalValue } from "@/utils/date";
import { splitLines } from "@/utils/form-validators";
import { CHANGE_LOG_ACTION_VALUE_ITEMS } from "@/utils/grammar";
import { isManualMessageId } from "@/utils/links";

import type { ChangeLogAction } from "@/types/change-log";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type ChangeLogItem = FetchChangeLogShape["entries"][number];

export function ChangeLogFormDialog({
	open,
	entry,
	onClose,
}: {
	open: boolean;
	entry: ChangeLogItem | null;
	onClose: () => void;
}) {
	const isEdit = entry !== null;
	const titleId = useId();

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-xl">
				<DialogHeader>
					<DialogTitle id={titleId}>
						{isEdit ? "Edit changelog entry" : "Add changelog entry"}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? "Update the changelog action, affected releases, and notes."
							: "Create a new entry in #change-log."}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<ChangeLogFormInner
						key={entry ? `edit-${entry.id}` : "create"}
						titleId={titleId}
						entry={entry}
						onClose={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ChangeLogFormInner({
	titleId,
	entry,
	onClose,
}: {
	titleId: string;
	entry: ChangeLogItem | null;
	onClose: () => void;
}) {
	const isEdit = entry !== null;
	const queryClient = useQueryClient();
	const [serverError, setServerError] = useState<string | null>(null);

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createChangeLogInput>) =>
			createChangeLogEntry({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateChangeLogInput>) =>
			updateChangeLogEntry({ data: input }),
	});

	const form = useAppForm({
		defaultValues: {
			action: (entry?.action ?? "added") as string,
			createdAt: entry ? toDateTimeLocalValue(entry.createdAt) : toDateTimeLocalValue(),
			circle: (entry?.circle
				? { id: entry.circle.id, name: entry.circle.name }
				: null) as CircleOption | null,
			releasesText: entry ? entry.releases.join("\n") : "",
			previousFormat: entry?.previousFormat ?? "",
			notes: entry?.notes ?? "",
			messageId: entry ? (isManualMessageId(entry.messageId) ? "" : entry.messageId) : "",
			messageIndex: entry ? String(entry.messageIndex) : "0",
			collectionMessageId: entry?.collectionMessageId ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const isoCreatedAt = fromDateTimeLocalValue(value.createdAt);
			const parsedIdx = Number.parseInt(value.messageIndex.trim() || "0", 10);

			const payload = {
				action: value.action as ChangeLogAction,
				createdAt: isoCreatedAt,
				circleId: value.circle?.id ?? null,
				releases: splitLines(value.releasesText),
				previousFormat: value.previousFormat || null,
				notes: value.notes || null,
				messageId: value.messageId || null,
				messageIndex: Number.isFinite(parsedIdx) ? parsedIdx : -1,
				collectionMessageId: value.collectionMessageId || null,
			};

			try {
				if (isEdit && entry) {
					const parsed = updateChangeLogInput.parse({ id: entry.id, ...payload });
					await updateMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] });
					toast.add({ type: "success", title: "Updated changelog entry" });
				} else {
					const parsed = createChangeLogInput.parse(payload);
					await createMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] });
					toast.add({ type: "success", title: "Created changelog entry" });
				}
				onClose();
			} catch (err) {
				setServerError(
					err instanceof Error
						? err.message
						: isEdit
							? "Failed to update changelog entry."
							: "Failed to create changelog entry.",
				);
			}
		},
	});

	return (
		<form
			aria-labelledby={titleId}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				e.stopPropagation();
				void form.handleSubmit();
			}}
			className="flex min-h-0 flex-1 flex-col gap-3"
		>
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
				{serverError && (
					<div
						role="alert"
						className="border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
					>
						{serverError}
					</div>
				)}

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="action">
						{(field) => (
							<field.SelectField
								label="Action"
								items={CHANGE_LOG_ACTION_VALUE_ITEMS}
								placeholder="Select action"
							/>
						)}
					</form.AppField>

					<form.AppField
						name="createdAt"
						validators={{
							onChange: ({ value }) =>
								!fromDateTimeLocalValue(value)
									? "Enter a valid date and time"
									: undefined,
						}}
					>
						{(field) => (
							<field.TextField label="Created at" type="datetime-local" required />
						)}
					</form.AppField>
				</div>

				<form.AppField name="circle">
					{(field) => (
						<field.CircleComboboxField
							label="Circle"
							placeholder="Optional — search circles..."
							description={
								isEdit && !entry.circle && entry.circleName
									? `Currently unlinked ("${entry.circleName}"). Select a valid circle or leave blank.`
									: undefined
							}
							autoFocus
							clearable
						/>
					)}
				</form.AppField>

				<form.AppField name="releasesText">
					{(field) => (
						<field.TextareaField
							label="Releases"
							placeholder="One release per line..."
							description="One release per line."
							rows={3}
						/>
					)}
				</form.AppField>

				<form.AppField name="previousFormat">
					{(field) => (
						<field.TextField
							label="Previous format"
							placeholder="Optional (e.g. MP3 320)"
						/>
					)}
				</form.AppField>

				<form.AppField name="notes">
					{(field) => (
						<field.TextareaField
							label="Notes"
							placeholder="Optional notes or links..."
							rows={2}
						/>
					)}
				</form.AppField>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_5.5rem_1fr]">
					<form.AppField name="messageId">
						{(field) => (
							<field.TextField
								label="Discord message ID"
								placeholder="Blank for manual"
								inputMode="numeric"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>

					<form.AppField
						name="messageIndex"
						validators={{
							onChange: ({ value }) => {
								const trimmed = value.trim();
								if (trimmed.length > 0 && !/^\d+$/.test(trimmed)) {
									return "Must be >= 0";
								}
								return undefined;
							},
						}}
					>
						{(field) => <field.TextField label="Index" inputMode="numeric" />}
					</form.AppField>

					<form.AppField name="collectionMessageId">
						{(field) => (
							<field.TextField
								label="#collections msg ID"
								placeholder="Optional"
								inputMode="numeric"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>
				</div>
			</div>

			<DialogFooter className="border-t border-border/60 pt-3">
				<form.Subscribe selector={(s) => s.isSubmitting}>
					{(isSubmitting) => (
						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting}
							onClick={onClose}
						>
							Cancel
						</Button>
					)}
				</form.Subscribe>
				<form.AppForm>
					<form.SubmitButton
						label={isEdit ? "Save changes" : "Create entry"}
						pendingLabel={isEdit ? "Saving..." : "Creating..."}
					/>
				</form.AppForm>
			</DialogFooter>
		</form>
	);
}

export function DeleteChangeLogDialog({
	entry,
	onClose,
}: {
	entry: ChangeLogItem | null;
	onClose: () => void;
}) {
	const deleteMutation = useConfirmActionMutation({
		mutationFn: async (id: number) => deleteChangeLogEntry({ data: { id } }),
		invalidateKeys: [["changeLogEntries"]],
		successMessage: "Deleted changelog entry",
		errorMessage: "Failed to delete changelog entry.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={entry !== null}
			onClose={onClose}
			title="Delete changelog entry"
			description={
				<>
					Permanently delete this changelog entry
					{entry?.circleName ? (
						<>
							{" "}
							for{" "}
							<code className="bg-accent px-1 py-0.5 text-foreground">
								{entry.circleName}
							</code>
						</>
					) : null}
					? This action cannot be undone.
				</>
			}
			confirmLabel="Delete entry"
			pendingLabel="Deleting..."
			isPending={deleteMutation.isPending}
			variant="destructive"
			disabled={!entry}
			onConfirm={() => entry && deleteMutation.mutate(entry.id)}
		/>
	);
}
