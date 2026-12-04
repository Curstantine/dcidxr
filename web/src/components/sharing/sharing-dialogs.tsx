import { useStore } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
	LucideChevronLeft,
	LucideChevronRight,
	LucideImagePlus,
	LucidePlus,
	LucideTrash2,
	LucideX,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import * as z from "zod/mini";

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
import { FieldLegend, FieldSet } from "@/components/field";
import { Input } from "@/components/input";
import { toast } from "@/components/toast";

import {
	cleanupSharingImages,
	createSharedRelease,
	createSharedReleaseInput,
	deleteSharedRelease,
	type FetchSharingShape,
	updateSharedRelease,
	updateSharedReleaseInput,
	uploadSharingImages,
} from "@/queries/sharing";

import { FormFieldError, shouldShowFieldError, useAppForm } from "@/integrations/form";
import { fromDateTimeLocalValue, toDateTimeLocalValue } from "@/utils/date";
import { getShareChannelTag, SHARE_FORMAT_VALUE_ITEMS } from "@/utils/grammar";
import { extractUrlHost, isManualMessageId } from "@/utils/links";

import type { ShareChannel, ShareFormatKind } from "@/types/sharing";

type SharingItem = FetchSharingShape["releases"][number];

type DownloadLinkDraft = {
	key: string;
	label: string;
	url: string;
};

type InfoLinkDraft = {
	key: string;
	label: string;
	url: string;
};

type ImageDraft =
	| {
			kind: "existing";
			id: string;
			key: string;
			url: string;
	  }
	| {
			kind: "staged";
			id: string;
			file: File;
			previewUrl: string;
	  };

const ALLOWED_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/avif",
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES = 10;
const urlSchema = z.url();

function revokeStagedUrls(items: ImageDraft[]) {
	for (const item of items) {
		if (item.kind === "staged") {
			URL.revokeObjectURL(item.previewUrl);
		}
	}
}

export function SharedReleaseFormDialog({
	channel,
	item,
	open,
	onClose,
}: {
	channel: ShareChannel;
	item: SharingItem | null;
	open: boolean;
	onClose: () => void;
}) {
	const isEdit = item !== null;
	const titleId = useId();
	const channelTag = getShareChannelTag(channel);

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
						{isEdit ? `Edit ${channelTag} release` : `Add ${channelTag} release`}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? "Update release metadata, links, and cover images."
							: `Create a new release entry in ${channelTag}.`}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<SharedReleaseFormInner
						key={item ? `edit-${item.id}` : "create"}
						titleId={titleId}
						channel={channel}
						item={item}
						onClose={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SharedReleaseFormInner({
	titleId,
	channel,
	item,
	onClose,
}: {
	titleId: string;
	channel: ShareChannel;
	item: SharingItem | null;
	onClose: () => void;
}) {
	const isEdit = item !== null;
	const queryClient = useQueryClient();
	const fileInputId = useId();

	const [images, setImages] = useState<ImageDraft[]>(() =>
		item
			? item.imageKeys.map((key, idx) => ({
					kind: "existing" as const,
					id: `${key}-${idx}`,
					key,
					url: item.images[idx] ?? key,
				}))
			: [],
	);
	const [serverError, setServerError] = useState<string | null>(null);
	const [isUploading, setIsUploading] = useState(false);

	const imagesRef = useRef<ImageDraft[]>([]);

	useEffect(() => {
		imagesRef.current = images;
	}, [images]);

	useEffect(() => {
		return () => {
			revokeStagedUrls(imagesRef.current);
		};
	}, []);

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createSharedReleaseInput>) =>
			createSharedRelease({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateSharedReleaseInput>) =>
			updateSharedRelease({ data: input }),
	});

	const handleFilesSelected = (fileList: FileList | null) => {
		if (!fileList || fileList.length === 0) return;

		const nextItems: ImageDraft[] = [];
		const incoming = Array.from(fileList);

		if (images.length + incoming.length > MAX_IMAGES) {
			setServerError(`You can attach at most ${MAX_IMAGES} cover images per release.`);
			return;
		}

		for (const file of incoming) {
			if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
				setServerError(`Unsupported image format for "${file.name}".`);
				revokeStagedUrls(nextItems);
				return;
			}
			if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
				setServerError(`"${file.name}" exceeds the 10 MB size limit.`);
				revokeStagedUrls(nextItems);
				return;
			}
			nextItems.push({
				kind: "staged",
				id: crypto.randomUUID(),
				file,
				previewUrl: URL.createObjectURL(file),
			});
		}

		setServerError(null);
		setImages((prev) => [...prev, ...nextItems]);
	};

	const moveImage = (index: number, delta: -1 | 1) => {
		setImages((prev) => {
			const nextIndex = index + delta;
			if (nextIndex < 0 || nextIndex >= prev.length) return prev;
			const copy = [...prev];
			const [moved] = copy.splice(index, 1);
			copy.splice(nextIndex, 0, moved);
			return copy;
		});
	};

	const removeImage = (id: string) => {
		setImages((prev) => {
			const target = prev.find((img) => img.id === id);
			if (target?.kind === "staged") {
				URL.revokeObjectURL(target.previewUrl);
			}
			return prev.filter((img) => img.id !== id);
		});
	};

	const form = useAppForm({
		defaultValues: {
			title: item?.title ?? "",
			artist: item?.artist ?? "",
			album: item?.album ?? "",
			event: item?.event ?? "",
			catalog: item?.catalog ?? "",
			genre: item?.genre ?? "",
			formatKind: (item?.formatKind ?? "lossless") as string,
			format: item?.format ?? "",
			authorName: item?.authorName ?? "",
			postedAt: item ? toDateTimeLocalValue(item.postedAt) : toDateTimeLocalValue(),
			messageId: item ? (isManualMessageId(item.messageId) ? "" : item.messageId) : "",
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
			const isoPostedAt = fromDateTimeLocalValue(value.postedAt);

			const normalizedDownloads = value.downloadLinks
				.filter((l) => l.url.trim().length > 0 || l.label.trim().length > 0)
				.map((l) => ({
					label: l.label.trim() || null,
					url: l.url.trim(),
				}));

			const normalizedInfos = value.infoLinks
				.filter((l) => l.url.trim().length > 0 || l.label.trim().length > 0)
				.map((l) => ({
					label: l.label.trim(),
					url: l.url.trim(),
				}));

			const stagedFiles = images.filter(
				(img): img is Extract<ImageDraft, { kind: "staged" }> => img.kind === "staged",
			);
			let newlyUploadedKeys: string[] = [];

			try {
				if (stagedFiles.length > 0) {
					setIsUploading(true);
					const formData = new FormData();
					formData.set("channel", channel);
					for (const staged of stagedFiles) {
						formData.append("files", staged.file);
					}
					const uploaded = await uploadSharingImages({ data: formData });
					newlyUploadedKeys = uploaded.keys;
				}
			} catch (err) {
				setIsUploading(false);
				setServerError(
					err instanceof Error ? err.message : "Failed to upload cover images.",
				);
				return;
			} finally {
				setIsUploading(false);
			}

			let uploadIdx = 0;
			const finalImageKeys = images.map((img) => {
				if (img.kind === "existing") return img.key;
				const key = newlyUploadedKeys[uploadIdx];
				uploadIdx += 1;
				return key;
			});

			const payload = {
				channel,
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
				messageId: value.messageId || null,
				downloadLinks: normalizedDownloads,
				infoLinks: normalizedInfos,
				imageKeys: finalImageKeys,
				notes: value.notes || null,
			};

			try {
				if (isEdit && item) {
					const parsed = updateSharedReleaseInput.parse({ id: item.id, ...payload });
					const saved = await updateMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["sharedReleases", channel] });
					toast.add({ type: "success", title: `Updated ${saved.title}` });
				} else {
					const parsed = createSharedReleaseInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["sharedReleases", channel] });
					toast.add({ type: "success", title: `Created ${saved.title}` });
				}
				onClose();
			} catch (err) {
				if (newlyUploadedKeys.length > 0) {
					void cleanupSharingImages({
						data: { channel, keys: newlyUploadedKeys },
					}).catch(() => {});
				}
				setServerError(err instanceof Error ? err.message : "Failed to save release.");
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

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<form.AppField name="authorName">
						{(field) => <field.TextField label="Author" placeholder="Optional" />}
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
				</div>

				<form.Field name="downloadLinks" mode="array">
					{(dlField) => (
						<FieldSet className="gap-2 rounded-md border border-border p-3">
							<div className="flex items-center justify-between gap-2">
								<FieldLegend variant="label" className="mb-0">
									Download links ({dlField.state.value.length})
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
								<p className="text-xs text-muted-foreground">No download links.</p>
							) : (
								<div className="flex flex-col gap-2">
									{dlField.state.value.map((link, idx) => (
										<div key={link.key} className="flex flex-col gap-1">
											<div className="grid grid-cols-[1fr_auto] items-start gap-2 sm:grid-cols-[auto_1fr_9rem_auto]">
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
															const trimmed = value.trim();
															const rowLabel =
																form.getFieldValue(
																	`downloadLinks[${idx}].label`,
																) ?? "";
															if (!trimmed) {
																return rowLabel.trim().length > 0
																	? "Download URL is required"
																	: "Enter a download URL or remove this row";
															}
															if (
																!urlSchema.safeParse(trimmed)
																	.success
															) {
																return "Enter a valid download URL";
															}
															return undefined;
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
						<FieldSet className="gap-2 rounded-md border border-border p-3">
							<div className="flex items-center justify-between gap-2">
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
								<div className="flex flex-col gap-2">
									{infoField.state.value.map((link, idx) => (
										<div
											key={link.key}
											className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[9rem_1fr_auto]"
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
													onChange: ({ value }) => {
														const trimmed = value.trim();
														if (!trimmed) {
															return "Enter an info URL or remove this row";
														}
														if (!urlSchema.safeParse(trimmed).success) {
															return "Enter a valid info URL";
														}
														return undefined;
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

				<FieldSet className="gap-2 rounded-md border border-border p-3">
					<div className="flex items-center justify-between gap-2">
						<FieldLegend variant="label" className="mb-0">
							Cover images ({images.length}/{MAX_IMAGES})
						</FieldLegend>
						<div>
							<form.Subscribe selector={(s) => s.isSubmitting}>
								{(isSubmitting) => (
									<input
										id={fileInputId}
										type="file"
										accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
										multiple
										disabled={
											images.length >= MAX_IMAGES ||
											isSubmitting ||
											isUploading
										}
										onChange={(e) => {
											handleFilesSelected(e.target.files);
											e.target.value = "";
										}}
										className="sr-only"
									/>
								)}
							</form.Subscribe>
							<label
								htmlFor={fileInputId}
								className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border px-2 text-xs font-medium transition-colors hover:bg-input/50"
							>
								<LucideImagePlus className="size-3" aria-hidden="true" />
								Upload images
							</label>
						</div>
					</div>

					<p className="text-xs/relaxed font-normal text-muted-foreground">
						JPEG, PNG, WebP, GIF, or AVIF up to 10 MB each.
					</p>

					{images.length > 0 && (
						<div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
							{images.map((img, idx) => {
								const src = img.kind === "existing" ? img.url : img.previewUrl;
								return (
									<div
										key={img.id}
										className="relative flex flex-col gap-1 rounded border border-border bg-muted/20 p-1"
									>
										<div className="aspect-square w-full overflow-hidden bg-muted">
											<img
												src={src}
												alt={`Cover ${idx + 1}`}
												className="size-full object-cover"
											/>
										</div>
										<div className="flex items-center justify-between gap-0.5">
											<div className="flex items-center gap-0.5">
												<Button
													type="button"
													size="icon-xs"
													variant="ghost"
													disabled={idx === 0}
													aria-label={`Move cover ${idx + 1} left`}
													title="Move left"
													onClick={() => moveImage(idx, -1)}
												>
													<LucideChevronLeft aria-hidden="true" />
												</Button>
												<Button
													type="button"
													size="icon-xs"
													variant="ghost"
													disabled={idx === images.length - 1}
													aria-label={`Move cover ${idx + 1} right`}
													title="Move right"
													onClick={() => moveImage(idx, 1)}
												>
													<LucideChevronRight aria-hidden="true" />
												</Button>
											</div>
											<Button
												type="button"
												size="icon-xs"
												variant="ghost"
												aria-label={`Remove cover ${idx + 1}`}
												title="Remove image"
												onClick={() => removeImage(img.id)}
											>
												<LucideX aria-hidden="true" />
											</Button>
										</div>
									</div>
								);
							})}
						</div>
					)}
				</FieldSet>

				<form.AppField name="notes">
					{(field) => (
						<field.TextareaField
							label="Notes"
							placeholder="Optional notes..."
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
						label={isEdit ? "Save changes" : "Create release"}
						pendingLabel={
							isUploading
								? "Uploading images..."
								: isEdit
									? "Saving..."
									: "Creating..."
						}
						isPending={isUploading}
					/>
				</form.AppForm>
			</DialogFooter>
		</form>
	);
}

export function DeleteSharedReleaseDialog({
	channel,
	item,
	onClose,
}: {
	channel: ShareChannel;
	item: SharingItem | null;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	const deleteMutation = useMutation({
		mutationFn: async (id: number) => deleteSharedRelease({ data: { id, channel } }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["sharedReleases", channel] });
			toast.add({ type: "success", title: `Deleted ${item?.title ?? "release"}` });
			onClose();
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : "Failed to delete release.",
			});
		},
	});

	return (
		<ConfirmActionDialog
			open={item !== null}
			onClose={onClose}
			title="Delete release"
			description={
				<>
					Permanently delete{" "}
					<code className="rounded bg-accent px-1 py-0.5 text-foreground">
						{item?.title}
					</code>
					{item && item.imageKeys.length > 0
						? ` and its ${item.imageKeys.length} cover image${item.imageKeys.length === 1 ? "" : "s"} from storage`
						: ""}
					? This action cannot be undone.
				</>
			}
			confirmLabel="Delete release"
			pendingLabel="Deleting..."
			isPending={deleteMutation.isPending}
			variant="destructive"
			disabled={!item}
			onConfirm={() => item && deleteMutation.mutate(item.id)}
		/>
	);
}
