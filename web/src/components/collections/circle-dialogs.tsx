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
import { Textarea } from "@/components/textarea";
import { toast } from "@/components/toast";

import {
	circleForEditQueryOptions,
	createCircle,
	createCircleInput,
	deleteCircle,
	type FetchCircleForEditShape,
	updateCircle,
	updateCircleInput,
} from "@/queries/circle";

import {
	type InfoLinkDraft,
	normalizeInfoLinkDrafts,
} from "@/components/sharing/sharing-form-sections";

import { FormFieldError, shouldShowFieldError, useAppForm } from "@/integrations/form";
import { splitLines, validateHttpUrl, validateNonNegativeInt } from "@/utils/form-validators";
import { CIRCLE_STATUS_ITEMS } from "@/utils/grammar";

import type { CircleStatus } from "@/types/circle";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type ReleaseDraft = {
	key: string;
	id?: number;
	name: string;
	megaLink: string;
	sizeMb: string;
	tracksText: string;
};

function createEmptyReleaseDraft(): ReleaseDraft {
	return {
		key: crypto.randomUUID(),
		name: "",
		megaLink: "",
		sizeMb: "0",
		tracksText: "",
	};
}

export function CircleFormDialog({
	open,
	circleId,
	onClose,
}: {
	open: boolean;
	circleId: number | null;
	onClose: () => void;
}) {
	const isEdit = circleId !== null;
	const titleId = useId();

	const editQuery = useQuery({
		...circleForEditQueryOptions(circleId ?? 0),
		enabled: open && circleId !== null,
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
					<DialogTitle id={titleId}>{isEdit ? "Edit circle" : "Add circle"}</DialogTitle>
					<DialogDescription>
						{isEdit
							? "Update circle metadata, releases, and track listings."
							: "Create a new circle entry in #collections."}
					</DialogDescription>
				</DialogHeader>

				{isEdit && editQuery.isLoading ? (
					<div className="py-8 text-center text-xs text-muted-foreground">
						Loading circle details...
					</div>
				) : isEdit && editQuery.isError ? (
					<div className="flex flex-col items-center gap-2 py-6 text-center text-xs text-destructive">
						<p>
							{editQuery.error instanceof Error
								? editQuery.error.message
								: "Failed to load circle details."}
						</p>
						<Button type="button" variant="outline" size="sm" onClick={onClose}>
							Close
						</Button>
					</div>
				) : isReady ? (
					<CircleFormInner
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

function CircleFormInner({
	titleId,
	initial,
	onClose,
}: {
	titleId: string;
	initial: FetchCircleForEditShape | null;
	onClose: () => void;
}) {
	const isEdit = initial !== null;
	const queryClient = useQueryClient();
	const [serverError, setServerError] = useState<string | null>(null);

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createCircleInput>) =>
			createCircle({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateCircleInput>) =>
			updateCircle({ data: input }),
	});

	const form = useAppForm({
		defaultValues: {
			name: initial?.name ?? "",
			status: (initial?.status ?? "incomplete") as string,
			statusText: initial?.statusText ?? "",
			megaLinksText: initial ? initial.megaLinks.join("\n") : "",
			infoLinks: initial
				? initial.infoLinks.map((l) => ({
						key: crypto.randomUUID(),
						label: l.label,
						url: l.url,
					}))
				: ([] as InfoLinkDraft[]),
			messageId: initial?.messageId ?? "",
			releases: initial
				? initial.releases.map((rel) => ({
						key: String(rel.id),
						id: rel.id as number | undefined,
						name: rel.name,
						megaLink: rel.megaLink,
						sizeMb: String(rel.sizeMb),
						tracksText: rel.tracks.map((t) => t.name).join("\n"),
					}))
				: ([] as ReleaseDraft[]),
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const megaLinks = splitLines(value.megaLinksText);
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);
			const parsedReleases = value.releases.map((rel) => {
				const parsedSize = Number.parseInt(rel.sizeMb.trim() || "0", 10);
				return {
					id: rel.id,
					name: rel.name,
					megaLink: rel.megaLink,
					sizeMb: Number.isFinite(parsedSize) ? parsedSize : -1,
					tracks: splitLines(rel.tracksText),
				};
			});

			const payload = {
				name: value.name,
				status: value.status as CircleStatus,
				statusText: value.statusText,
				megaLinks,
				infoLinks: normalizedInfos,
				messageId: value.messageId || null,
				releases: parsedReleases,
			};

			try {
				if (isEdit && initial) {
					const parsed = updateCircleInput.parse({ id: initial.id, ...payload });
					const saved = await updateMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["circles"] }),
						queryClient.invalidateQueries({ queryKey: ["circleOptions"] }),
						queryClient.invalidateQueries({ queryKey: ["missingDiscographies"] }),
						queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] }),
					]);
					toast.add({ type: "success", title: `Updated circle ${saved.name}` });
				} else {
					const parsed = createCircleInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["circles"] }),
						queryClient.invalidateQueries({ queryKey: ["circleOptions"] }),
						queryClient.invalidateQueries({ queryKey: ["missingDiscographies"] }),
						queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] }),
					]);
					toast.add({ type: "success", title: `Created circle ${saved.name}` });
				}
				onClose();
			} catch (err) {
				setServerError(
					err instanceof Error
						? err.message
						: isEdit
							? "Failed to update circle."
							: "Failed to create circle.",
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
					name="name"
					validators={{
						onChange: ({ value }) =>
							value.trim().length === 0 ? "Circle name is required" : undefined,
					}}
				>
					{(field) => (
						<field.TextField
							label="Circle name"
							placeholder="e.g. SOUND HOLIC"
							autoFocus
							required
						/>
					)}
				</form.AppField>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="status">
						{(field) => (
							<field.SelectField
								label="Status"
								items={CIRCLE_STATUS_ITEMS}
								placeholder="Select status"
							/>
						)}
					</form.AppField>

					<form.AppField name="statusText">
						{(field) => (
							<field.TextField
								label="Status text"
								placeholder="Optional (defaults to status)"
							/>
						)}
					</form.AppField>
				</div>

				<form.AppField
					name="megaLinksText"
					validators={{
						onChange: ({ value }) => {
							for (const line of splitLines(value)) {
								const error = validateHttpUrl(line);
								if (error) {
									return `Invalid URL: ${line}`;
								}
							}
							return undefined;
						},
					}}
				>
					{(field) => (
						<field.TextareaField
							label="MEGA links"
							placeholder="https://mega.nz/..."
							description="One MEGA URL per line."
							rows={2}
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
						/>
					)}
				</form.AppField>

				<form.AppField name="messageId">
					{(field) => (
						<field.TextField
							label="Discord message ID"
							placeholder="Optional"
							inputMode="numeric"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
						/>
					)}
				</form.AppField>

				<form.Field name="infoLinks" mode="array">
					{(infoField) => (
						<FieldSet className="gap-1.5 border border-border p-2">
							<div className="flex items-center justify-between gap-1.5">
								<FieldLegend variant="label" className="mb-0">
									Info links ({infoField.state.value.length})
								</FieldLegend>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() =>
										infoField.pushValue({
											key: crypto.randomUUID(),
											label: "",
											url: "",
										})
									}
								>
									<span
										className="iconify size-3 lucide--plus"
										aria-hidden="true"
									/>
									Add link
								</Button>
							</div>

							{infoField.state.value.length === 0 ? (
								<p className="text-xs text-muted-foreground">No info links.</p>
							) : (
								<div className="flex flex-col gap-1.5">
									{infoField.state.value.map((link, idx) => (
										<div
											key={link.key}
											className="grid grid-cols-[1fr_auto] items-center gap-1.5 sm:grid-cols-[9rem_1fr_auto]"
										>
											<form.Field name={`infoLinks[${idx}].label`}>
												{(labelField) => (
													<Input
														name={labelField.name}
														value={labelField.state.value}
														onBlur={labelField.handleBlur}
														onChange={(e) =>
															labelField.handleChange(e.target.value)
														}
														placeholder="Label (e.g. VGMdb)"
														aria-label={`Info link ${idx + 1} label`}
													/>
												)}
											</form.Field>

											<form.Field
												name={`infoLinks[${idx}].url`}
												validators={{
													onChange: ({ value }) =>
														validateHttpUrl(
															value,
															"Enter an info URL or remove this row",
														),
												}}
											>
												{(urlField) => {
													const showError = shouldShowFieldError(
														urlField.state.meta.isBlurred,
														submissionAttempts,
														urlField.state.meta.isValid,
													);
													return (
														<div className="flex flex-col gap-1">
															<Input
																name={urlField.name}
																type="url"
																value={urlField.state.value}
																onBlur={urlField.handleBlur}
																onChange={(e) =>
																	urlField.handleChange(
																		e.target.value,
																	)
																}
																placeholder="https://vgmdb.net/..."
																aria-label={`Info link ${idx + 1} URL`}
																aria-invalid={
																	showError || undefined
																}
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																required
															/>
															<FormFieldError
																errors={urlField.state.meta.errors}
																show={showError}
															/>
														</div>
													);
												}}
											</form.Field>

											<Button
												type="button"
												size="icon-sm"
												variant="ghost"
												aria-label={`Remove info link ${idx + 1}`}
												title="Remove info link"
												onClick={() => infoField.removeValue(idx)}
											>
												<span
													className="iconify lucide--trash-2"
													aria-hidden="true"
												/>
											</Button>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.Field name="releases" mode="array">
					{(releasesField) => (
						<FieldSet className="gap-1.5 border border-border p-2">
							<div className="flex items-center justify-between gap-1.5">
								<FieldLegend variant="label" className="mb-0">
									Releases ({releasesField.state.value.length})
								</FieldLegend>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() =>
										releasesField.pushValue(createEmptyReleaseDraft())
									}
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
									No releases added yet.
								</p>
							) : (
								<div className="flex flex-col gap-1.5">
									{releasesField.state.value.map((rel, idx) => {
										const trackCount = splitLines(rel.tracksText).length;
										return (
											<div
												key={rel.key}
												className="flex flex-col gap-1 border border-border/80 bg-muted/20 p-1.5"
											>
												<div className="flex items-center justify-between gap-1.5">
													<span className="text-[11px] leading-none font-medium text-muted-foreground">
														Release #{idx + 1}
													</span>
													<Button
														type="button"
														size="icon-xs"
														variant="ghost"
														aria-label={`Remove release ${idx + 1}`}
														title="Remove release"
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

												<div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_6rem]">
													<form.Field
														name={`releases[${idx}].name`}
														validators={{
															onChange: ({ value }) =>
																value.trim().length === 0
																	? "Release name is required"
																	: undefined,
														}}
													>
														{(nameField) => {
															const showError = shouldShowFieldError(
																nameField.state.meta.isBlurred,
																submissionAttempts,
																nameField.state.meta.isValid,
															);
															return (
																<div className="flex flex-col gap-1">
																	<Input
																		name={nameField.name}
																		value={
																			nameField.state.value
																		}
																		onBlur={
																			nameField.handleBlur
																		}
																		onChange={(e) =>
																			nameField.handleChange(
																				e.target.value,
																			)
																		}
																		placeholder="Release name"
																		aria-label={`Release ${idx + 1} name`}
																		aria-invalid={
																			showError || undefined
																		}
																		required
																	/>
																	<FormFieldError
																		errors={
																			nameField.state.meta
																				.errors
																		}
																		show={showError}
																	/>
																</div>
															);
														}}
													</form.Field>

													<form.Field
														name={`releases[${idx}].sizeMb`}
														validators={{
															onChange: ({ value }) =>
																validateNonNegativeInt(value),
														}}
													>
														{(sizeField) => {
															const showError = shouldShowFieldError(
																sizeField.state.meta.isBlurred,
																submissionAttempts,
																sizeField.state.meta.isValid,
															);
															return (
																<div className="flex flex-col gap-1">
																	<Input
																		name={sizeField.name}
																		value={
																			sizeField.state.value
																		}
																		onBlur={
																			sizeField.handleBlur
																		}
																		onChange={(e) =>
																			sizeField.handleChange(
																				e.target.value,
																			)
																		}
																		placeholder="MB"
																		aria-label={`Release ${idx + 1} size in MB`}
																		aria-invalid={
																			showError || undefined
																		}
																		inputMode="numeric"
																	/>
																	<FormFieldError
																		errors={
																			sizeField.state.meta
																				.errors
																		}
																		show={showError}
																	/>
																</div>
															);
														}}
													</form.Field>
												</div>

												<form.Field
													name={`releases[${idx}].megaLink`}
													validators={{
														onChange: ({ value }) =>
															validateHttpUrl(
																value,
																"Release URL is required",
															),
													}}
												>
													{(linkField) => {
														const showError = shouldShowFieldError(
															linkField.state.meta.isBlurred,
															submissionAttempts,
															linkField.state.meta.isValid,
														);
														return (
															<div className="flex flex-col gap-1">
																<Input
																	name={linkField.name}
																	type="url"
																	value={linkField.state.value}
																	onBlur={linkField.handleBlur}
																	onChange={(e) =>
																		linkField.handleChange(
																			e.target.value,
																		)
																	}
																	placeholder="https://mega.nz/..."
																	aria-label={`Release ${idx + 1} MEGA link`}
																	aria-invalid={
																		showError || undefined
																	}
																	autoCorrect="off"
																	autoCapitalize="none"
																	spellCheck={false}
																	required
																/>
																<FormFieldError
																	errors={
																		linkField.state.meta.errors
																	}
																	show={showError}
																/>
															</div>
														);
													}}
												</form.Field>

												<form.Field name={`releases[${idx}].tracksText`}>
													{(tracksField) => (
														<details className="group/tracks border border-border/60 px-1.5 py-0.5">
															<summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
																<span
																	className="iconify size-3 transition-transform lucide--chevron-right group-open/tracks:rotate-90"
																	aria-hidden="true"
																/>
																<span>Tracks ({trackCount})</span>
															</summary>
															<div className="pt-1 pb-0.5">
																<Textarea
																	name={tracksField.name}
																	value={tracksField.state.value}
																	onBlur={tracksField.handleBlur}
																	onChange={(e) =>
																		tracksField.handleChange(
																			e.target.value,
																		)
																	}
																	placeholder="One track name per line..."
																	aria-label={`Release ${idx + 1} tracks`}
																	rows={2}
																	className="min-h-12 py-1"
																/>
															</div>
														</details>
													)}
												</form.Field>
											</div>
										);
									})}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>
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
						label={isEdit ? "Save changes" : "Create circle"}
						pendingLabel={isEdit ? "Saving..." : "Creating..."}
					/>
				</form.AppForm>
			</DialogFooter>
		</form>
	);
}

export function DeleteCircleDialog({
	circle,
	onClose,
}: {
	circle: { id: number; name: string } | null;
	onClose: () => void;
}) {
	const deleteMutation = useConfirmActionMutation({
		mutationFn: async (id: number) => deleteCircle({ data: { id } }),
		invalidateKeys: [
			["circles"],
			["circleOptions"],
			["missingDiscographies"],
			["changeLogEntries"],
		],
		successMessage: () => `Deleted circle ${circle?.name ?? ""}`,
		errorMessage: "Failed to delete circle.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={circle !== null}
			onClose={onClose}
			title="Delete circle"
			description={
				<>
					Permanently delete{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">{circle?.name}</code>{" "}
					along with all its releases and tracks? This action cannot be undone.
				</>
			}
			confirmLabel="Delete circle"
			pendingLabel="Deleting..."
			isPending={deleteMutation.isPending}
			variant="destructive"
			disabled={!circle}
			onConfirm={() => circle && deleteMutation.mutate(circle.id)}
		/>
	);
}
