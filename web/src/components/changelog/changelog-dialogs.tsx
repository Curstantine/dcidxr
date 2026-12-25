import { useSelector } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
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

import { FormAlert, useAppForm } from "@/integrations/form";
import { toDateTimeLocalValue } from "@/utils/date";
import { splitLines, validateNonNegativeInt } from "@/utils/form-validators";
import { getChangeLogActionValueItems } from "@/utils/grammar";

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
	const [isDirty, setIsDirty] = useState(false);

	return (
		<Dialog
			open={open}
			preventDismiss={isDirty}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					setIsDirty(false);
					onClose();
				}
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
						onDirtyChange={setIsDirty}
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
	onDirtyChange,
}: {
	titleId: string;
	entry: ChangeLogItem | null;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const isEdit = entry !== null;
	const isMessageLocked = Boolean(entry?.messageId);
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
			messageId: entry?.messageId ?? "",
			messageIndex: entry ? String(entry.messageIndex) : "0",
			collectionMessageId: entry?.collectionMessageId ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const parsedIdx = Number.parseInt(value.messageIndex.trim() || "0", 10);

			const payload = {
				action: value.action as ChangeLogAction,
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
					const res = await updateMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] });
					toast.add({
						type: "success",
						title: "Updated changelog entry",
						description: res.circleSyncQueued
							? `Queued MEGA rescan for ${value.circle?.name ?? "circle"} and indexing.`
							: "Queued search indexing.",
					});
				} else {
					const parsed = createChangeLogInput.parse(payload);
					const res = await createMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] });
					toast.add({
						type: "success",
						title: "Created changelog entry",
						description: res.circleSyncQueued
							? `Queued MEGA rescan for ${value.circle?.name ?? "circle"} and indexing.`
							: "Queued search indexing.",
					});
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

	const isFormDirty = useSelector(form.store, (state) => state.isDirty);

	useEffect(() => {
		onDirtyChange(isFormDirty);
		return () => onDirtyChange(false);
	}, [isFormDirty, onDirtyChange]);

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
				<FormAlert error={serverError} />

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="action">
						{(field) => (
							<field.SelectField
								label="Action"
								items={getChangeLogActionValueItems()}
								placeholder="Select action"
							/>
						)}
					</form.AppField>

					<form.AppField name="createdAt">
						{(field) => (
							<field.TextField label="Created at" type="datetime-local" readOnly />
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
								tooltip={
									isMessageLocked
										? "Locked to preserve Discord sync identity."
										: undefined
								}
								placeholder="Blank for manual"
								inputMode="numeric"
								readOnly={isMessageLocked}
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>

					<form.AppField
						name="messageIndex"
						validators={{
							onChange: ({ value }) => validateNonNegativeInt(value),
						}}
					>
						{(field) => (
							<field.TextField
								label="Index"
								tooltip="0-based position of this entry within a Discord message. Leave as 0 for manual entries, or increment (1, 2, …) when multiple entries share the same Discord message ID."
								inputMode="numeric"
								readOnly={isMessageLocked}
							/>
						)}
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

			<form.AppForm>
				<form.FormDialogFooter
					onClose={onClose}
					label={isEdit ? "Save changes" : "Create entry"}
					pendingLabel={isEdit ? "Saving..." : "Creating..."}
				/>
			</form.AppForm>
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
