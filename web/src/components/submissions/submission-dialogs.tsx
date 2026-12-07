import { useStore } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LucidePlus, LucideTrash2 } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "@/components/badge";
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
import { DownloadHostIcon } from "@/components/download-host-icon";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/field";
import { Input } from "@/components/input";
import { SharingCoverManager } from "@/components/sharing/sharing-cover-manager";
import {
	type DownloadLinkDraft,
	type InfoLinkDraft,
	normalizeDownloadLinkDrafts,
	normalizeInfoLinkDrafts,
	useSharingImageDrafts,
} from "@/components/sharing/sharing-form-sections";
import { Textarea } from "@/components/textarea";
import { toast } from "@/components/toast";

import { cleanupSharingImages, uploadSharingImages } from "@/queries/sharing";
import {
	approveSharedReleaseSubmission,
	approveSharedReleaseSubmissionInput,
	cleanupSubmissionImages,
	createSharedReleaseSubmission,
	createSharedReleaseSubmissionInput,
	rejectSharedReleaseSubmission,
	rejectSharedReleaseSubmissionInput,
	type SubmissionItem,
	updateSharedReleaseSubmission,
	updateSharedReleaseSubmissionInput,
	uploadSubmissionImages,
	withdrawSharedReleaseSubmission,
} from "@/queries/submissions";

import { FormFieldError, shouldShowFieldError, useAppForm } from "@/integrations/form";
import { fromDateTimeLocalValue, toDateTimeLocalValue } from "@/utils/date";
import { validateHttpUrl } from "@/utils/form-validators";
import {
	getShareChannelTag,
	SHARE_CHANNEL_VALUE_ITEMS,
	SHARE_FORMAT_VALUE_ITEMS,
} from "@/utils/grammar";
import { extractUrlHost } from "@/utils/links";

import type { ShareChannel, ShareFormatKind } from "@/types/sharing";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

export function SubmitReleaseDialog({
	open,
	onClose,
	initialChannel = "upload",
	item = null,
	userName,
}: {
	open: boolean;
	onClose: () => void;
	initialChannel?: ShareChannel;
	item?: SubmissionItem | null;
	userName: string;
}) {
	const isEdit = item !== null;
	const titleId = useId();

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
						{isEdit ? "Edit pending submission" : "Submit release for approval"}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? "Update your pending submission before an admin reviews it."
							: "Submitted releases are reviewed by an admin before appearing on the channel page."}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<SubmitReleaseFormInner
						key={item ? `edit-sub-${item.id}` : `create-sub-${initialChannel}`}
						titleId={titleId}
						initialChannel={initialChannel}
						item={item}
						userName={userName}
						onClose={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SubmitReleaseFormInner({
	titleId,
	initialChannel,
	item,
	userName,
	onClose,
}: {
	titleId: string;
	initialChannel: ShareChannel;
	item: SubmissionItem | null;
	userName: string;
	onClose: () => void;
}) {
	const isEdit = item !== null;
	const queryClient = useQueryClient();
	const fileInputId = useId();
	const anonymousCheckboxId = useId();

	const [serverError, setServerError] = useState<string | null>(null);
	const [isAnonymous, setIsAnonymous] = useState<boolean>(item?.isAnonymous ?? false);

	const {
		images,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	} = useSharingImageDrafts(() =>
		item
			? item.imageKeys.map((key, idx) => ({
					kind: "existing" as const,
					id: `${key}-${idx}`,
					key,
					url: item.images[idx] ?? key,
				}))
			: [],
	);

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createSharedReleaseSubmissionInput>) =>
			createSharedReleaseSubmission({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateSharedReleaseSubmissionInput>) =>
			updateSharedReleaseSubmission({ data: input }),
	});

	const form = useAppForm({
		defaultValues: {
			channel: (item?.channel ?? initialChannel) as string,
			title: item?.title ?? "",
			artist: item?.artist ?? "",
			album: item?.album ?? "",
			event: item?.event ?? "",
			catalog: item?.catalog ?? "",
			genre: item?.genre ?? "",
			formatKind: (item?.formatKind ?? "lossless") as string,
			format: item?.format ?? "",
			downloadLinks: item
				? item.downloadLinks.map((l) => ({
						key: crypto.randomUUID(),
						label: l.label ?? "",
						url: l.url,
					}))
				: ([{ key: crypto.randomUUID(), label: "", url: "" }] as DownloadLinkDraft[]),
			infoLinks: item
				? item.infoLinks.map((l) => ({
						key: crypto.randomUUID(),
						label: l.label,
						url: l.url,
					}))
				: ([] as InfoLinkDraft[]),
			notes: item?.notes ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);

			const normalizedDownloads = normalizeDownloadLinkDrafts(value.downloadLinks);
			if (normalizedDownloads.length === 0) {
				setServerError("At least one valid download link is required.");
				return;
			}
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);

			let finalImageKeys: string[] = [];
			let newlyUploadedKeys: string[] = [];

			try {
				const uploaded = await uploadPendingAndMerge(async (files) => {
					const formData = new FormData();
					if (item) {
						formData.set("submissionId", String(item.id));
					}
					for (const file of files) {
						formData.append("files", file);
					}
					return await uploadSubmissionImages({ data: formData });
				});
				finalImageKeys = uploaded.finalImageKeys;
				newlyUploadedKeys = uploaded.newlyUploadedKeys;
			} catch (err) {
				setServerError(
					err instanceof Error ? err.message : "Failed to upload cover images.",
				);
				return;
			}

			const payload = {
				channel: value.channel as ShareChannel,
				title: value.title,
				artist: value.artist || null,
				album: value.album || null,
				event: value.event || null,
				catalog: value.catalog || null,
				format: value.format || null,
				formatKind: value.formatKind as ShareFormatKind,
				genre: value.genre || null,
				isAnonymous,
				downloadLinks: normalizedDownloads,
				infoLinks: normalizedInfos,
				imageKeys: finalImageKeys,
				notes: value.notes || null,
			};

			try {
				if (isEdit && item) {
					const parsed = updateSharedReleaseSubmissionInput.parse({
						id: item.id,
						...payload,
					});
					const saved = await updateMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["submissions"] });
					toast.add({ type: "success", title: `Updated submission "${saved.title}"` });
				} else {
					const parsed = createSharedReleaseSubmissionInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["submissions"] });
					toast.add({
						type: "success",
						title: `Submitted "${saved.title}" to ${getShareChannelTag(saved.channel)}`,
					});
				}
				onClose();
			} catch (err) {
				if (newlyUploadedKeys.length > 0) {
					void cleanupSubmissionImages({ data: { keys: newlyUploadedKeys } }).catch(
						() => {},
					);
				}
				setServerError(err instanceof Error ? err.message : "Failed to submit release.");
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
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
					>
						{serverError}
					</div>
				)}

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_1fr]">
					<form.AppField name="channel">
						{(field) => (
							<field.SelectField
								label="Channel"
								items={SHARE_CHANNEL_VALUE_ITEMS}
								placeholder="Select channel"
							/>
						)}
					</form.AppField>

					<form.AppField
						name="title"
						validators={{
							onChange: ({ value }) =>
								value.trim().length === 0 ? "Title is required" : undefined,
						}}
					>
						{(field) => (
							<field.TextField
								label="Title"
								placeholder="Release title"
								autoFocus
								required
							/>
						)}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="artist">
						{(field) => (
							<field.TextField label="Artist / Circle" placeholder="Optional" />
						)}
					</form.AppField>

					<form.AppField name="album">
						{(field) => <field.TextField label="Album" placeholder="Optional" />}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<form.AppField name="event">
						{(field) => <field.TextField label="Event" placeholder="e.g. C104" />}
					</form.AppField>

					<form.AppField name="catalog">
						{(field) => (
							<field.TextField
								label="Catalog"
								placeholder="e.g. ABCD-0001"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>

					<form.AppField name="genre">
						{(field) => <field.TextField label="Genre" placeholder="Optional" />}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="formatKind">
						{(field) => (
							<field.SelectField
								label="Format category"
								items={SHARE_FORMAT_VALUE_ITEMS}
								placeholder="Select category"
							/>
						)}
					</form.AppField>

					<form.AppField name="format">
						{(field) => (
							<field.TextField
								label="Format label"
								placeholder="e.g. FLAC 24bit, MP3 320"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>
				</div>

				<form.Field name="downloadLinks" mode="array">
					{(dlField) => (
						<FieldSet className="gap-1.5 rounded-md border border-border p-2">
							<div className="flex items-center justify-between gap-1.5">
								<FieldLegend variant="label" className="mb-0">
									Download links ({dlField.state.value.length}) *
								</FieldLegend>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() =>
										dlField.pushValue({
											key: crypto.randomUUID(),
											label: "",
											url: "",
										})
									}
								>
									<LucidePlus className="size-3" aria-hidden="true" />
									Add link
								</Button>
							</div>

							{dlField.state.value.length === 0 ? (
								<p className="text-xs text-destructive">
									At least one download link is required.
								</p>
							) : (
								<div className="flex flex-col gap-1.5">
									{dlField.state.value.map((link, idx) => (
										<div key={link.key} className="flex flex-col gap-1">
											<div className="grid grid-cols-[1fr_auto] items-start gap-1.5 sm:grid-cols-[auto_1fr_9rem_auto]">
												<form.Subscribe
													selector={(s) =>
														s.values.downloadLinks[idx]?.url ?? ""
													}
												>
													{(currentUrl) => {
														const hostPreview =
															extractUrlHost(currentUrl);
														return (
															<div className="hidden size-7 items-center justify-center border border-input bg-input/20 sm:flex dark:bg-input/30">
																{hostPreview ? (
																	<DownloadHostIcon
																		host={hostPreview}
																	/>
																) : (
																	<span className="text-[10px] text-muted-foreground">
																		?
																	</span>
																)}
															</div>
														);
													}}
												</form.Subscribe>

												<form.Field
													name={`downloadLinks[${idx}].url`}
													validators={{
														onChange: ({ value }) => {
															const rowLabel =
																form.getFieldValue(
																	`downloadLinks[${idx}].label`,
																) ?? "";
															return validateHttpUrl(
																value,
																rowLabel.trim().length > 0
																	? "Download URL is required"
																	: "Enter a download URL or remove this row",
															);
														},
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
																	placeholder="https://mega.nz/..."
																	aria-label={`Download link ${idx + 1} URL`}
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
																		urlField.state.meta.errors
																	}
																	show={showError}
																/>
															</div>
														);
													}}
												</form.Field>

												<form.Field name={`downloadLinks[${idx}].label`}>
													{(labelField) => (
														<Input
															name={labelField.name}
															value={labelField.state.value}
															onBlur={labelField.handleBlur}
															onChange={(e) =>
																labelField.handleChange(
																	e.target.value,
																)
															}
															placeholder="Label (optional)"
															aria-label={`Download link ${idx + 1} label`}
														/>
													)}
												</form.Field>

												<Button
													type="button"
													size="icon-sm"
													variant="ghost"
													disabled={dlField.state.value.length <= 1}
													aria-label={`Remove download link ${idx + 1}`}
													title="Remove link"
													onClick={() => dlField.removeValue(idx)}
												>
													<LucideTrash2 aria-hidden="true" />
												</Button>
											</div>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.Field name="infoLinks" mode="array">
					{(infoField) => (
						<FieldSet className="gap-1.5 rounded-md border border-border p-2">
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
									<LucidePlus className="size-3" aria-hidden="true" />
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
												<LucideTrash2 aria-hidden="true" />
											</Button>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.Subscribe selector={(s) => s.isSubmitting}>
					{(isSubmitting) => (
						<SharingCoverManager
							fileInputId={fileInputId}
							images={images}
							disabled={isSubmitting || isUploading}
							onFilesSelected={(files) => handleFilesSelected(files, setServerError)}
							onMoveImage={moveImage}
							onRemoveImage={(idx) => {
								const target = images[idx];
								if (target) removeImage(target.id);
							}}
						/>
					)}
				</form.Subscribe>

				<form.AppField name="notes">
					{(field) => (
						<field.TextareaField
							label="Notes"
							placeholder="Optional notes..."
							rows={2}
						/>
					)}
				</form.AppField>

				<label
					htmlFor={anonymousCheckboxId}
					className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-2 py-1.5 text-xs"
				>
					<input
						id={anonymousCheckboxId}
						type="checkbox"
						checked={isAnonymous}
						onChange={(e) => setIsAnonymous(e.target.checked)}
						className="mt-0.5 size-3.5 accent-primary"
					/>
					<div className="flex flex-col gap-0.5">
						<span className="font-medium text-foreground">Post anonymously</span>
						<span className="text-muted-foreground">
							{isAnonymous
								? 'The published release will be credited to "Anonymous". Admins can still see your account name during review.'
								: `The published release will be credited to "${userName}".`}
						</span>
					</div>
				</label>
			</div>

			<DialogFooter className="border-t border-border/60 pt-3">
				<form.Subscribe selector={(s) => s.isSubmitting}>
					{(isSubmitting) => (
						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting || isUploading}
							onClick={onClose}
						>
							Cancel
						</Button>
					)}
				</form.Subscribe>
				<form.AppForm>
					<form.SubmitButton
						label={isEdit ? "Save changes" : "Submit for approval"}
						pendingLabel={
							isUploading
								? "Uploading images..."
								: isEdit
									? "Saving..."
									: "Submitting..."
						}
						isPending={isUploading}
					/>
				</form.AppForm>
			</DialogFooter>
		</form>
	);
}

export function ReviewApproveSubmissionDialog({
	item,
	onClose,
}: {
	item: SubmissionItem | null;
	onClose: () => void;
}) {
	const titleId = useId();

	return (
		<Dialog
			open={item !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle id={titleId}>Review &amp; approve submission</DialogTitle>
					<DialogDescription>
						Edit any metadata, channel, or cover images before publishing this release.
					</DialogDescription>
				</DialogHeader>

				{item !== null && (
					<ReviewApproveFormInner
						key={`review-${item.id}`}
						titleId={titleId}
						item={item}
						onClose={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ReviewApproveFormInner({
	titleId,
	item,
	onClose,
}: {
	titleId: string;
	item: SubmissionItem;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const fileInputId = useId();
	const [serverError, setServerError] = useState<string | null>(null);

	const {
		images,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	} = useSharingImageDrafts(() =>
		item.imageKeys.map((key, idx) => ({
			kind: "existing" as const,
			id: `${key}-${idx}`,
			key,
			url: item.images[idx] ?? key,
		})),
	);

	const approveMutation = useMutation({
		mutationFn: async (input: z.infer<typeof approveSharedReleaseSubmissionInput>) =>
			approveSharedReleaseSubmission({ data: input }),
	});

	const defaultAuthorName = item.isAnonymous ? "Anonymous" : (item.submittedBy?.name ?? "");

	const form = useAppForm({
		defaultValues: {
			channel: item.channel as string,
			title: item.title,
			artist: item.artist ?? "",
			album: item.album ?? "",
			event: item.event ?? "",
			catalog: item.catalog ?? "",
			genre: item.genre ?? "",
			formatKind: item.formatKind as string,
			format: item.format ?? "",
			authorName: defaultAuthorName,
			postedAt: toDateTimeLocalValue(),
			downloadLinks: item.downloadLinks.map((l) => ({
				key: crypto.randomUUID(),
				label: l.label ?? "",
				url: l.url,
			})),
			infoLinks: item.infoLinks.map((l) => ({
				key: crypto.randomUUID(),
				label: l.label,
				url: l.url,
			})),
			notes: item.notes ?? "",
			reviewNote: "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const isoPostedAt = fromDateTimeLocalValue(value.postedAt);

			const normalizedDownloads = normalizeDownloadLinkDrafts(value.downloadLinks);
			if (normalizedDownloads.length === 0) {
				setServerError("At least one valid download link is required.");
				return;
			}
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);
			const targetChannel = value.channel as ShareChannel;

			let finalImageKeys: string[] = [];
			let newlyUploadedKeys: string[] = [];

			try {
				const uploaded = await uploadPendingAndMerge(async (files) => {
					const formData = new FormData();
					formData.set("channel", targetChannel);
					for (const file of files) {
						formData.append("files", file);
					}
					return await uploadSharingImages({ data: formData });
				});
				finalImageKeys = uploaded.finalImageKeys;
				newlyUploadedKeys = uploaded.newlyUploadedKeys;
			} catch (err) {
				setServerError(
					err instanceof Error ? err.message : "Failed to upload cover images.",
				);
				return;
			}

			const payload = {
				id: item.id,
				channel: targetChannel,
				title: value.title,
				artist: value.artist || null,
				album: value.album || null,
				event: value.event || null,
				catalog: value.catalog || null,
				format: value.format || null,
				formatKind: value.formatKind as ShareFormatKind,
				genre: value.genre || null,
				authorName: value.authorName || null,
				postedAt: isoPostedAt,
				downloadLinks: normalizedDownloads,
				infoLinks: normalizedInfos,
				imageKeys: finalImageKeys,
				notes: value.notes || null,
				reviewNote: value.reviewNote || null,
			};

			try {
				const parsed = approveSharedReleaseSubmissionInput.parse(payload);
				const saved = await approveMutation.mutateAsync(parsed);
				await Promise.all([
					queryClient.invalidateQueries({ queryKey: ["submissions"] }),
					queryClient.invalidateQueries({ queryKey: ["sharedReleases", saved.channel] }),
				]);
				toast.add({
					type: "success",
					title: `Approved & published "${saved.title}" to ${getShareChannelTag(saved.channel)}`,
				});
				onClose();
			} catch (err) {
				if (newlyUploadedKeys.length > 0) {
					void cleanupSharingImages({
						data: { channel: targetChannel, keys: newlyUploadedKeys },
					}).catch(() => {});
				}
				setServerError(
					err instanceof Error ? err.message : "Failed to approve submission.",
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
				<div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs">
					<span className="text-muted-foreground">Submitted by:</span>
					<span className="font-medium text-foreground">
						{item.submittedBy
							? `${item.submittedBy.name}${item.submittedBy.email ? ` (${item.submittedBy.email})` : ""}`
							: "Deleted user"}
					</span>
					{item.isAnonymous && <Badge variant="outline">Requested Anonymous</Badge>}
				</div>

				{serverError && (
					<div
						role="alert"
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
					>
						{serverError}
					</div>
				)}

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_1fr]">
					<form.AppField name="channel">
						{(field) => (
							<field.SelectField
								label="Channel"
								items={SHARE_CHANNEL_VALUE_ITEMS}
								placeholder="Select channel"
							/>
						)}
					</form.AppField>

					<form.AppField
						name="title"
						validators={{
							onChange: ({ value }) =>
								value.trim().length === 0 ? "Title is required" : undefined,
						}}
					>
						{(field) => (
							<field.TextField label="Title" placeholder="Release title" required />
						)}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="artist">
						{(field) => (
							<field.TextField label="Artist / Circle" placeholder="Optional" />
						)}
					</form.AppField>

					<form.AppField name="album">
						{(field) => <field.TextField label="Album" placeholder="Optional" />}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<form.AppField name="event">
						{(field) => <field.TextField label="Event" placeholder="e.g. C104" />}
					</form.AppField>

					<form.AppField name="catalog">
						{(field) => (
							<field.TextField
								label="Catalog"
								placeholder="e.g. ABCD-0001"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>

					<form.AppField name="genre">
						{(field) => <field.TextField label="Genre" placeholder="Optional" />}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="formatKind">
						{(field) => (
							<field.SelectField
								label="Format category"
								items={SHARE_FORMAT_VALUE_ITEMS}
								placeholder="Select category"
							/>
						)}
					</form.AppField>

					<form.AppField name="format">
						{(field) => (
							<field.TextField
								label="Format label"
								placeholder="e.g. FLAC 24bit, MP3 320"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
							/>
						)}
					</form.AppField>
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<form.AppField name="authorName">
						{(field) => (
							<field.TextField
								label="Published author name"
								placeholder="Leave blank for default"
							/>
						)}
					</form.AppField>

					<form.AppField
						name="postedAt"
						validators={{
							onChange: ({ value }) =>
								!fromDateTimeLocalValue(value)
									? "Enter a valid posted date and time"
									: undefined,
						}}
					>
						{(field) => (
							<field.TextField label="Posted at" type="datetime-local" required />
						)}
					</form.AppField>
				</div>

				<form.Field name="downloadLinks" mode="array">
					{(dlField) => (
						<FieldSet className="gap-1.5 rounded-md border border-border p-2">
							<div className="flex items-center justify-between gap-1.5">
								<FieldLegend variant="label" className="mb-0">
									Download links ({dlField.state.value.length}) *
								</FieldLegend>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() =>
										dlField.pushValue({
											key: crypto.randomUUID(),
											label: "",
											url: "",
										})
									}
								>
									<LucidePlus className="size-3" aria-hidden="true" />
									Add link
								</Button>
							</div>

							{dlField.state.value.length === 0 ? (
								<p className="text-xs text-destructive">
									At least one download link is required.
								</p>
							) : (
								<div className="flex flex-col gap-1.5">
									{dlField.state.value.map((link, idx) => (
										<div key={link.key} className="flex flex-col gap-1">
											<div className="grid grid-cols-[1fr_auto] items-start gap-1.5 sm:grid-cols-[auto_1fr_9rem_auto]">
												<form.Subscribe
													selector={(s) =>
														s.values.downloadLinks[idx]?.url ?? ""
													}
												>
													{(currentUrl) => {
														const hostPreview =
															extractUrlHost(currentUrl);
														return (
															<div className="hidden size-7 items-center justify-center border border-input bg-input/20 sm:flex dark:bg-input/30">
																{hostPreview ? (
																	<DownloadHostIcon
																		host={hostPreview}
																	/>
																) : (
																	<span className="text-[10px] text-muted-foreground">
																		?
																	</span>
																)}
															</div>
														);
													}}
												</form.Subscribe>

												<form.Field
													name={`downloadLinks[${idx}].url`}
													validators={{
														onChange: ({ value }) => {
															const rowLabel =
																form.getFieldValue(
																	`downloadLinks[${idx}].label`,
																) ?? "";
															return validateHttpUrl(
																value,
																rowLabel.trim().length > 0
																	? "Download URL is required"
																	: "Enter a download URL or remove this row",
															);
														},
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
																	placeholder="https://mega.nz/..."
																	aria-label={`Download link ${idx + 1} URL`}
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
																		urlField.state.meta.errors
																	}
																	show={showError}
																/>
															</div>
														);
													}}
												</form.Field>

												<form.Field name={`downloadLinks[${idx}].label`}>
													{(labelField) => (
														<Input
															name={labelField.name}
															value={labelField.state.value}
															onBlur={labelField.handleBlur}
															onChange={(e) =>
																labelField.handleChange(
																	e.target.value,
																)
															}
															placeholder="Label (optional)"
															aria-label={`Download link ${idx + 1} label`}
														/>
													)}
												</form.Field>

												<Button
													type="button"
													size="icon-sm"
													variant="ghost"
													disabled={dlField.state.value.length <= 1}
													aria-label={`Remove download link ${idx + 1}`}
													title="Remove link"
													onClick={() => dlField.removeValue(idx)}
												>
													<LucideTrash2 aria-hidden="true" />
												</Button>
											</div>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.Field name="infoLinks" mode="array">
					{(infoField) => (
						<FieldSet className="gap-1.5 rounded-md border border-border p-2">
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
									<LucidePlus className="size-3" aria-hidden="true" />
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
												<LucideTrash2 aria-hidden="true" />
											</Button>
										</div>
									))}
								</div>
							)}
						</FieldSet>
					)}
				</form.Field>

				<form.Subscribe selector={(s) => s.isSubmitting}>
					{(isSubmitting) => (
						<SharingCoverManager
							fileInputId={fileInputId}
							images={images}
							disabled={isSubmitting || isUploading}
							onFilesSelected={(files) => handleFilesSelected(files, setServerError)}
							onMoveImage={moveImage}
							onRemoveImage={(idx) => {
								const target = images[idx];
								if (target) removeImage(target.id);
							}}
						/>
					)}
				</form.Subscribe>

				<form.AppField name="notes">
					{(field) => (
						<field.TextareaField
							label="Release notes"
							placeholder="Optional notes..."
							rows={2}
						/>
					)}
				</form.AppField>

				<form.AppField name="reviewNote">
					{(field) => (
						<field.TextareaField
							label="Approval note (optional)"
							placeholder="Optional note visible to the submitter..."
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
							disabled={isSubmitting || isUploading}
							onClick={onClose}
						>
							Cancel
						</Button>
					)}
				</form.Subscribe>
				<form.AppForm>
					<form.SubmitButton
						label="Approve & publish"
						pendingLabel={isUploading ? "Uploading images..." : "Publishing..."}
						isPending={isUploading}
					/>
				</form.AppForm>
			</DialogFooter>
		</form>
	);
}

export function QuickApproveSubmissionDialog({
	item,
	onClose,
}: {
	item: SubmissionItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (target: SubmissionItem) =>
			approveSharedReleaseSubmission({
				data: {
					id: target.id,
					channel: target.channel,
					title: target.title,
					artist: target.artist,
					album: target.album,
					event: target.event,
					catalog: target.catalog,
					format: target.format,
					formatKind: target.formatKind,
					genre: target.genre,
					authorName: target.isAnonymous
						? "Anonymous"
						: (target.submittedBy?.name ?? null),
					postedAt: new Date().toISOString(),
					downloadLinks: target.downloadLinks.map((l) => ({
						label: l.label,
						url: l.url,
					})),
					infoLinks: target.infoLinks.map((l) => ({
						label: l.label,
						url: l.url,
					})),
					imageKeys: target.imageKeys,
					notes: target.notes,
					reviewNote: null,
				},
			}),
		onSuccess: async (saved) => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["submissions"] }),
				queryClient.invalidateQueries({ queryKey: ["sharedReleases", saved.channel] }),
			]);
			toast.add({
				type: "success",
				title: `Approved & published "${saved.title}" to ${getShareChannelTag(saved.channel)}`,
			});
			onClose();
		},
		onError: (error) => {
			toast.add({
				type: "error",
				title: error instanceof Error ? error.message : "Failed to approve submission.",
			});
		},
	});

	return (
		<ConfirmActionDialog
			open={item !== null}
			onClose={onClose}
			title="Approve submission"
			description={
				item ? (
					<>
						Publish{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{item.title}
						</code>{" "}
						to{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{getShareChannelTag(item.channel)}
						</code>{" "}
						as{" "}
						<span className="font-medium text-foreground">
							{item.isAnonymous ? "Anonymous" : (item.submittedBy?.name ?? "Unknown")}
						</span>
						?
					</>
				) : null
			}
			confirmLabel="Approve & publish"
			pendingLabel="Publishing..."
			isPending={mutation.isPending}
			disabled={!item}
			onConfirm={() => item && mutation.mutate(item)}
		/>
	);
}

export function RejectSubmissionDialog({
	item,
	onClose,
}: {
	item: SubmissionItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const noteId = useId();
	const [reviewNote, setReviewNote] = useState("");
	const [error, setError] = useState<string | null>(null);

	const mutation = useMutation({
		mutationFn: async (input: z.infer<typeof rejectSharedReleaseSubmissionInput>) =>
			rejectSharedReleaseSubmission({ data: input }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["submissions"] });
			toast.add({
				type: "success",
				title: `Rejected "${item?.title ?? "submission"}"`,
			});
			setReviewNote("");
			onClose();
		},
		onError: (err) => {
			setError(err instanceof Error ? err.message : "Failed to reject submission.");
		},
	});

	return (
		<Dialog
			open={item !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					setReviewNote("");
					setError(null);
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Reject submission</DialogTitle>
					<DialogDescription>
						Reject{" "}
						<code className="rounded bg-accent px-1 py-0.5 text-foreground">
							{item?.title}
						</code>
						? Any uploaded cover images will be deleted.
					</DialogDescription>
				</DialogHeader>

				<form
					onSubmit={(e) => {
						e.preventDefault();
						if (!item) return;
						const parsed = rejectSharedReleaseSubmissionInput.safeParse({
							id: item.id,
							reviewNote: reviewNote.trim() || null,
						});
						if (!parsed.success) {
							setError(parsed.error.issues[0]?.message ?? "Invalid rejection note.");
							return;
						}
						setError(null);
						mutation.mutate(parsed.data);
					}}
					className="flex flex-col gap-3"
				>
					{error && (
						<div
							role="alert"
							className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
						>
							{error}
						</div>
					)}

					<Field>
						<FieldLabel htmlFor={noteId}>Rejection note (optional)</FieldLabel>
						<Textarea
							id={noteId}
							value={reviewNote}
							onChange={(e) => setReviewNote(e.target.value)}
							placeholder="e.g. Dead link, duplicate release, wrong format..."
							maxLength={500}
							rows={3}
						/>
					</Field>

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={mutation.isPending}
							onClick={onClose}
						>
							Cancel
						</Button>
						<Button type="submit" variant="destructive" disabled={mutation.isPending}>
							{mutation.isPending ? "Rejecting..." : "Reject submission"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export function WithdrawSubmissionDialog({
	item,
	onClose,
}: {
	item: SubmissionItem | null;
	onClose: () => void;
}) {
	const mutation = useConfirmActionMutation({
		mutationFn: async (id: number) => withdrawSharedReleaseSubmission({ data: { id } }),
		invalidateKeys: [["submissions"]],
		successMessage: () => `Withdrew "${item?.title ?? "submission"}"`,
		errorMessage: "Failed to withdraw submission.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={item !== null}
			onClose={onClose}
			title="Withdraw submission"
			description={
				<>
					Withdraw and delete your pending submission{" "}
					<code className="rounded bg-accent px-1 py-0.5 text-foreground">
						{item?.title}
					</code>
					? This action cannot be undone.
				</>
			}
			confirmLabel="Withdraw"
			pendingLabel="Withdrawing..."
			isPending={mutation.isPending}
			variant="destructive"
			disabled={!item}
			onConfirm={() => item && mutation.mutate(item.id)}
		/>
	);
}
