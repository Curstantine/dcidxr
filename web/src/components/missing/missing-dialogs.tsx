import { useSelector } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { Button } from "@/components/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { FieldLegend, FieldSet } from "@/components/field";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { toast } from "@/components/toast";

import type { CircleOption } from "@/queries/circle";
import {
	createMissingDiscography,
	createMissingInput,
	deleteMissingDiscography,
	type FetchMissingForEditShape,
	missingForEditQueryOptions,
	updateMissingDiscography,
	updateMissingInput,
} from "@/queries/missing";

import { FormAlert, useAppForm } from "@/integrations/form";
import { validateNonNegativeInt } from "@/utils/form-validators";
import { getMissingFormatLabel, getMissingFormatValueItems } from "@/utils/grammar";

import type { MissingFormat } from "@/types/missing";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type MissingReleaseDraft = {
	key: string;
	format: MissingFormat;
	formatLabel: string;
	content: string;
};

function createReleaseDraft(
	format: MissingFormat = "lossless",
	formatLabel?: string,
): MissingReleaseDraft {
	return {
		key: crypto.randomUUID(),
		format,
		formatLabel: formatLabel ?? getMissingFormatLabel(format),
		content: "",
	};
}

export function MissingFormDialog({
	open,
	discographyId,
	onClose,
}: {
	open: boolean;
	discographyId: number | null;
	onClose: () => void;
}) {
	const isEdit = discographyId !== null;
	const titleId = useId();
	const [isDirty, setIsDirty] = useState(false);

	const editQuery = useQuery({
		...missingForEditQueryOptions(discographyId ?? 0),
		enabled: open && discographyId !== null,
	});

	const isReady = open && (!isEdit || Boolean(editQuery.data));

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
			<DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle id={titleId}>
						{isEdit ? "Edit missing discography" : "Add missing discography"}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? "Update the linked circle, missing releases, and notes."
							: "Create a new entry in #missing-discogs."}
					</DialogDescription>
				</DialogHeader>

				{isEdit && editQuery.isLoading ? (
					<div className="py-8 text-center text-xs text-muted-foreground">
						Loading discography details...
					</div>
				) : isEdit && editQuery.isError ? (
					<div className="flex flex-col items-center gap-2 py-6 text-center text-xs text-destructive">
						<p>
							{editQuery.error instanceof Error
								? editQuery.error.message
								: "Failed to load missing discography."}
						</p>
						<Button type="button" variant="outline" size="sm" onClick={onClose}>
							Close
						</Button>
					</div>
				) : isReady ? (
					<MissingFormInner
						key={editQuery.data ? `edit-${editQuery.data.id}` : "create"}
						titleId={titleId}
						initial={isEdit ? (editQuery.data ?? null) : null}
						onClose={onClose}
						onDirtyChange={setIsDirty}
					/>
				) : null}
			</DialogContent>
		</Dialog>
	);
}

function MissingFormInner({
	titleId,
	initial,
	onClose,
	onDirtyChange,
}: {
	titleId: string;
	initial: FetchMissingForEditShape | null;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const isEdit = initial !== null;
	const isMessageLocked = Boolean(initial?.messageId);
	const queryClient = useQueryClient();
	const [serverError, setServerError] = useState<string | null>(null);

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createMissingInput>) =>
			createMissingDiscography({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateMissingInput>) =>
			updateMissingDiscography({ data: input }),
	});

	const form = useAppForm({
		defaultValues: {
			circle: (initial?.circle
				? { id: initial.circle.id, name: initial.circle.name }
				: null) as CircleOption | null,
			messageId: initial?.messageId ?? "",
			messageIndex: initial ? String(initial.messageIndex) : "0",
			notes: initial?.notes ?? "",
			releases: initial
				? initial.releases.map((rel) => ({
						key: String(rel.id),
						format: rel.format,
						formatLabel: rel.formatLabel,
						content: rel.content,
					}))
				: [createReleaseDraft()],
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			if (!value.circle) return;
			const parsedIdx = Number.parseInt(value.messageIndex.trim() || "0", 10);
			const payload = {
				circleId: value.circle.id,
				messageId: value.messageId || null,
				messageIndex: Number.isFinite(parsedIdx) ? parsedIdx : -1,
				notes: value.notes || null,
				releases: value.releases.map((rel) => ({
					format: rel.format,
					formatLabel: rel.formatLabel,
					content: rel.content,
				})),
			};

			try {
				if (isEdit && initial) {
					const parsed = updateMissingInput.parse({ id: initial.id, ...payload });
					const saved = await updateMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["missingDiscographies"] }),
						queryClient.invalidateQueries({ queryKey: ["circles"] }),
					]);
					toast.add({
						type: "success",
						title: `Updated missing entry for ${saved.circleName}`,
						description: "Queued search indexing.",
					});
				} else {
					const parsed = createMissingInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["missingDiscographies"] }),
						queryClient.invalidateQueries({ queryKey: ["circles"] }),
					]);
					toast.add({
						type: "success",
						title: `Added missing entry for ${saved.circleName}`,
						description: "Queued search indexing.",
					});
				}
				onClose();
			} catch (err) {
				setServerError(
					err instanceof Error
						? err.message
						: isEdit
							? "Failed to update missing entry."
							: "Failed to create missing entry.",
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

				<form.AppField
					name="circle"
					validators={{
						onChange: ({ value }) =>
							value === null ? "Select a circle from #collections" : undefined,
					}}
				>
					{(field) => (
						<field.CircleComboboxField
							label="Circle"
							placeholder="Search circles..."
							description={
								isEdit && !initial.circle && initial.circleName
									? `Currently unlinked ("${initial.circleName}"). Select a valid circle from #collections.`
									: "Search and select an existing circle from #collections."
							}
							autoFocus
							required
						/>
					)}
				</form.AppField>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem]">
					<form.AppField name="messageId">
						{(field) => (
							<field.TextField
								label="Discord message ID"
								tooltip={
									isMessageLocked
										? "Locked to preserve Discord sync identity."
										: undefined
								}
								placeholder="Leave blank for manual entry"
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
				</div>

				<form.Field name="releases" mode="array">
					{(releasesField) => (
						<FieldSet className="gap-1.5 rounded-md border border-border p-2">
							<div className="flex items-center justify-between gap-1.5">
								<FieldLegend variant="label" className="mb-0">
									Missing releases ({releasesField.state.value.length})
								</FieldLegend>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() => {
										const last = releasesField.state.value.at(-1);
										releasesField.pushValue(
											createReleaseDraft(
												last?.format ?? "lossless",
												last?.formatLabel,
											),
										);
									}}
								>
									<span
										className="iconify size-3 lucide--plus"
										aria-hidden="true"
									/>
									Add release
								</Button>
							</div>

							{releasesField.state.value.length === 0 ? (
								<p className="text-xs text-muted-foreground">
									No missing releases added.
								</p>
							) : (
								<div className="flex flex-col gap-1.5">
									{releasesField.state.value.map((rel, idx) => (
										<div
											key={rel.key}
											className="flex flex-col gap-1 rounded-md border border-border/80 bg-muted/20 p-1.5"
										>
											<div className="flex items-center justify-between gap-1.5">
												<span className="text-[11px] leading-none font-medium text-muted-foreground">
													Item #{idx + 1}
												</span>
												<div className="flex items-center gap-0.5">
													<Button
														type="button"
														size="icon-xs"
														variant="ghost"
														disabled={idx === 0}
														aria-label={`Move item ${idx + 1} up`}
														title="Move up"
														onClick={() =>
															releasesField.swapValues(idx, idx - 1)
														}
													>
														<span
															className="iconify lucide--arrow-up"
															aria-hidden="true"
														/>
													</Button>
													<Button
														type="button"
														size="icon-xs"
														variant="ghost"
														disabled={
															idx ===
															releasesField.state.value.length - 1
														}
														aria-label={`Move item ${idx + 1} down`}
														title="Move down"
														onClick={() =>
															releasesField.swapValues(idx, idx + 1)
														}
													>
														<span
															className="iconify lucide--arrow-down"
															aria-hidden="true"
														/>
													</Button>
													<Button
														type="button"
														size="icon-xs"
														variant="ghost"
														aria-label={`Remove item ${idx + 1}`}
														title="Remove"
														onClick={() =>
															releasesField.removeValue(idx)
														}
													>
														<span
															className="iconify lucide--trash-2"
															aria-hidden="true"
														/>
													</Button>
												</div>
											</div>

											<div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8.5rem_1fr]">
												<form.Field name={`releases[${idx}].format`}>
													{(formatField) => (
														<Select<MissingFormat>
															name={formatField.name}
															items={getMissingFormatValueItems()}
															value={formatField.state.value}
															onValueChange={(nextFormat) => {
																if (nextFormat === null) return;
																const prevFormat =
																	formatField.state.value;
																const prevDefault =
																	getMissingFormatLabel(
																		prevFormat,
																	);
																const currentLabel =
																	form.getFieldValue(
																		`releases[${idx}].formatLabel`,
																	);
																formatField.handleChange(
																	nextFormat,
																);
																if (
																	!currentLabel.trim() ||
																	currentLabel === prevDefault
																) {
																	form.setFieldValue(
																		`releases[${idx}].formatLabel`,
																		getMissingFormatLabel(
																			nextFormat,
																		),
																	);
																}
															}}
														>
															<SelectTrigger
																aria-label={`Item ${idx + 1} format`}
																className="w-full"
															>
																<SelectValue placeholder="Format" />
															</SelectTrigger>
															<SelectContent
																alignItemWithTrigger={false}
															>
																<SelectGroup>
																	{getMissingFormatValueItems().map(
																		(item) => (
																			<SelectItem
																				key={item.value}
																				value={item.value}
																			>
																				{item.label}
																			</SelectItem>
																		),
																	)}
																</SelectGroup>
															</SelectContent>
														</Select>
													)}
												</form.Field>

												<form.AppField
													name={`releases[${idx}].formatLabel`}
													validators={{
														onChange: ({ value }) =>
															value.trim().length === 0
																? "Format label is required"
																: undefined,
													}}
												>
													{(labelField) => (
														<labelField.InlineTextField
															placeholder="Section label (e.g. Lossless)"
															ariaLabel={`Item ${idx + 1} format label`}
															required
														/>
													)}
												</form.AppField>
											</div>

											<form.AppField
												name={`releases[${idx}].content`}
												validators={{
													onChange: ({ value }) =>
														value.trim().length === 0
															? "Release content is required"
															: undefined,
												}}
											>
												{(contentField) => (
													<contentField.InlineTextField
														placeholder="Release name or catalog info"
														ariaLabel={`Item ${idx + 1} content`}
														required
													/>
												)}
											</form.AppField>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.AppField name="notes">
					{(field) => (
						<field.TextareaField
							label="Notes"
							placeholder="Optional notes or links..."
							rows={2}
						/>
					)}
				</form.AppField>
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

export function DeleteMissingDialog({
	discography,
	onClose,
}: {
	discography: { id: number; circleName: string } | null;
	onClose: () => void;
}) {
	const deleteMutation = useConfirmActionMutation({
		mutationFn: async (id: number) => deleteMissingDiscography({ data: { id } }),
		invalidateKeys: [["missingDiscographies"], ["circles"]],
		successMessage: () => `Deleted missing entry for ${discography?.circleName ?? ""}`,
		errorMessage: "Failed to delete missing entry.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={discography !== null}
			onClose={onClose}
			title="Delete missing discography"
			description={
				<>
					Permanently delete the missing discography entry for{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">
						{discography?.circleName}
					</code>
					? This action cannot be undone.
				</>
			}
			confirmLabel="Delete entry"
			pendingLabel="Deleting..."
			isPending={deleteMutation.isPending}
			variant="destructive"
			disabled={!discography}
			onConfirm={() => discography && deleteMutation.mutate(discography.id)}
		/>
	);
}
