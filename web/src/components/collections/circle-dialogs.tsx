import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Button } from "@/components/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import {
	FieldArraySection,
	normalizeInfoLinkDrafts,
	RemoveRowButton,
	toInfoLinkDrafts,
	validateInfoLinkUrl,
} from "@/components/sharing/sharing-form-sections";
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

import { FormAlert, useAppForm } from "@/integrations/form";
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
	const isMessageLocked = Boolean(initial?.messageId);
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
			infoLinks: toInfoLinkDrafts(initial?.infoLinks),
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
					toast.add({
						type: "success",
						title: `Updated circle ${saved.name}`,
						description: saved.hasMegaLinks
							? "Queued MEGA sync and indexing."
							: "Queued search indexing.",
					});
				} else {
					const parsed = createCircleInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["circles"] }),
						queryClient.invalidateQueries({ queryKey: ["circleOptions"] }),
						queryClient.invalidateQueries({ queryKey: ["missingDiscographies"] }),
						queryClient.invalidateQueries({ queryKey: ["changeLogEntries"] }),
					]);
					toast.add({
						type: "success",
						title: `Created circle ${saved.name}`,
						description: saved.hasMegaLinks
							? "Queued MEGA sync and indexing."
							: "Queued search indexing.",
					});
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
							tooltip={
								isMessageLocked
									? "Locked to preserve Discord sync identity."
									: undefined
							}
							placeholder="Optional"
							inputMode="numeric"
							readOnly={isMessageLocked}
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
						/>
					)}
				</form.AppField>

				<form.Field name="infoLinks" mode="array">
					{(infoField) => (
						<FieldArraySection
							legend={`Info links (${infoField.state.value.length})`}
							addLabel="Add link"
							onAdd={() =>
								infoField.pushValue({
									key: crypto.randomUUID(),
									label: "",
									url: "",
								})
							}
							count={infoField.state.value.length}
							emptyText="No info links."
						>
							{infoField.state.value.map((link, idx) => (
								<div
									key={link.key}
									className="grid grid-cols-[1fr_auto] items-center gap-1.5 sm:grid-cols-[9rem_1fr_auto]"
								>
									<form.AppField name={`infoLinks[${idx}].label`}>
										{(labelField) => (
											<labelField.InlineTextField
												placeholder="Label (e.g. VGMdb)"
												ariaLabel={`Info link ${idx + 1} label`}
											/>
										)}
									</form.AppField>

									<form.AppField
										name={`infoLinks[${idx}].url`}
										validators={{
											onChange: ({ value }) => validateInfoLinkUrl(value),
										}}
									>
										{(urlField) => (
											<urlField.InlineTextField
												type="url"
												placeholder="https://vgmdb.net/..."
												ariaLabel={`Info link ${idx + 1} URL`}
												autoCorrect="off"
												autoCapitalize="none"
												spellCheck={false}
												required
											/>
										)}
									</form.AppField>

									<RemoveRowButton
										ariaLabel={`Remove info link ${idx + 1}`}
										title="Remove info link"
										onClick={() => infoField.removeValue(idx)}
									/>
								</div>
							))}
						</FieldArraySection>
					)}
				</form.Field>

				<form.Field name="releases" mode="array">
					{(releasesField) => (
						<FieldArraySection
							legend={`Releases (${releasesField.state.value.length})`}
							addLabel="Add release"
							onAdd={() => releasesField.pushValue(createEmptyReleaseDraft())}
							count={releasesField.state.value.length}
							emptyText="No releases added yet."
						>
							{releasesField.state.value.map((rel, idx) => {
								const trackCount = splitLines(rel.tracksText).length;
								return (
									<div
										key={rel.key}
										className="flex flex-col gap-1 rounded-md border border-border/80 bg-muted/20 p-1.5"
									>
										<div className="flex items-center justify-between gap-1.5">
											<span className="text-[11px] leading-none font-medium text-muted-foreground">
												Release #{idx + 1}
											</span>
											<RemoveRowButton
												size="icon-xs"
												ariaLabel={`Remove release ${idx + 1}`}
												title="Remove release"
												onClick={() => releasesField.removeValue(idx)}
											/>
										</div>

										<div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_6rem]">
											<form.AppField
												name={`releases[${idx}].name`}
												validators={{
													onChange: ({ value }) =>
														value.trim().length === 0
															? "Release name is required"
															: undefined,
												}}
											>
												{(nameField) => (
													<nameField.InlineTextField
														placeholder="Release name"
														ariaLabel={`Release ${idx + 1} name`}
														required
													/>
												)}
											</form.AppField>

											<form.AppField
												name={`releases[${idx}].sizeMb`}
												validators={{
													onChange: ({ value }) =>
														validateNonNegativeInt(value),
												}}
											>
												{(sizeField) => (
													<sizeField.InlineTextField
														placeholder="MB"
														ariaLabel={`Release ${idx + 1} size in MB`}
														inputMode="numeric"
													/>
												)}
											</form.AppField>
										</div>

										<form.AppField
											name={`releases[${idx}].megaLink`}
											validators={{
												onChange: ({ value }) =>
													validateHttpUrl(
														value,
														"Release URL is required",
													),
											}}
										>
											{(linkField) => (
												<linkField.InlineTextField
													type="url"
													placeholder="https://mega.nz/..."
													ariaLabel={`Release ${idx + 1} MEGA link`}
													autoCorrect="off"
													autoCapitalize="none"
													spellCheck={false}
													required
												/>
											)}
										</form.AppField>

										<form.Field name={`releases[${idx}].tracksText`}>
											{(tracksField) => (
												<details className="group/tracks rounded-md border border-border/60 px-1.5 py-0.5">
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
						</FieldArraySection>
					)}
				</form.Field>
			</div>

			<form.AppForm>
				<form.FormDialogFooter
					onClose={onClose}
					label={isEdit ? "Save changes" : "Create circle"}
					pendingLabel={isEdit ? "Saving..." : "Creating..."}
				/>
			</form.AppForm>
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
