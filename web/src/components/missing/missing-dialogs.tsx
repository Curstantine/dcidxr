import { useStore } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { FieldLegend, FieldSet } from "@/components/field";
import { Input } from "@/components/input";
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

import { FormFieldError, shouldShowFieldError, useAppForm } from "@/integrations/form";
import { getMissingFormatLabel, MISSING_FORMAT_VALUE_ITEMS } from "@/utils/grammar";
import { isManualMessageId } from "@/utils/links";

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

	const editQuery = useQuery({
		...missingForEditQueryOptions(discographyId ?? 0),
		enabled: open && discographyId !== null,
	});

	const isReady = open && (!isEdit || Boolean(editQuery.data));

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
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
}: {
	titleId: string;
	initial: FetchMissingForEditShape | null;
	onClose: () => void;
}) {
	const isEdit = initial !== null;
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
			messageId: initial
				? isManualMessageId(initial.messageId)
					? ""
					: initial.messageId
				: "",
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

	const submissionAttempts = useStore(form.store, (state) => state.submissionAttempts);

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
								placeholder="Leave blank for manual entry"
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
				</div>

				<form.Field name="releases" mode="array">
					{(releasesField) => (
						<FieldSet className="gap-1.5 border border-border p-2">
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
											className="flex flex-col gap-1 border border-border/80 bg-muted/20 p-1.5"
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
															items={MISSING_FORMAT_VALUE_ITEMS}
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
																	{MISSING_FORMAT_VALUE_ITEMS.map(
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

												<form.Field
													name={`releases[${idx}].formatLabel`}
													validators={{
														onChange: ({ value }) =>
															value.trim().length === 0
																? "Format label is required"
																: undefined,
													}}
												>
													{(labelField) => {
														const showError = shouldShowFieldError(
															labelField.state.meta.isBlurred,
															submissionAttempts,
															labelField.state.meta.isValid,
														);
														return (
															<div className="flex flex-col gap-1">
																<Input
																	name={labelField.name}
																	value={labelField.state.value}
																	onBlur={labelField.handleBlur}
																	onChange={(e) =>
																		labelField.handleChange(
																			e.target.value,
																		)
																	}
																	placeholder="Section label (e.g. Lossless)"
																	aria-label={`Item ${idx + 1} format label`}
																	aria-invalid={
																		showError || undefined
																	}
																	required
																/>
																<FormFieldError
																	errors={
																		labelField.state.meta.errors
																	}
																	show={showError}
																/>
															</div>
														);
													}}
												</form.Field>
											</div>

											<form.Field
												name={`releases[${idx}].content`}
												validators={{
													onChange: ({ value }) =>
														value.trim().length === 0
															? "Release content is required"
															: undefined,
												}}
											>
												{(contentField) => {
													const showError = shouldShowFieldError(
														contentField.state.meta.isBlurred,
														submissionAttempts,
														contentField.state.meta.isValid,
													);
													return (
														<div className="flex flex-col gap-1">
															<Input
																name={contentField.name}
																value={contentField.state.value}
																onBlur={contentField.handleBlur}
																onChange={(e) =>
																	contentField.handleChange(
																		e.target.value,
																	)
																}
																placeholder="Release name or catalog info"
																aria-label={`Item ${idx + 1} content`}
																aria-invalid={
																	showError || undefined
																}
																required
															/>
															<FormFieldError
																errors={
																	contentField.state.meta.errors
																}
																show={showError}
															/>
														</div>
													);
												}}
											</form.Field>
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
