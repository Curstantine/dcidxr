import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { SharingCoverManager } from "@/components/sharing/sharing-cover-manager";
import {
	DownloadHostPreview,
	FieldArraySection,
	normalizeDownloadLinkDrafts,
	normalizeInfoLinkDrafts,
	RemoveRowButton,
	toDownloadLinkDrafts,
	toExistingImageDrafts,
	toInfoLinkDrafts,
	useSharingImageDrafts,
	validateDownloadLinkUrl,
	validateInfoLinkUrl,
} from "@/components/sharing/sharing-form-sections";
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

import { FormAlert, useAppForm } from "@/integrations/form";
import { fromDateTimeLocalValue, toDateTimeLocalValue } from "@/utils/date";
import { getShareChannelTag, SHARE_FORMAT_VALUE_ITEMS } from "@/utils/grammar";
import { isManualMessageId } from "@/utils/links";

import type { ShareChannel, ShareFormatKind } from "@/types/sharing";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type SharingItem = FetchSharingShape["releases"][number];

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

	const [serverError, setServerError] = useState<string | null>(null);
	const {
		images,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	} = useSharingImageDrafts(() => toExistingImageDrafts(item));

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createSharedReleaseInput>) =>
			createSharedRelease({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateSharedReleaseInput>) =>
			updateSharedRelease({ data: input }),
	});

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
			createdAt: item ? toDateTimeLocalValue(item.createdAt) : toDateTimeLocalValue(),
			messageId: item ? (isManualMessageId(item.messageId) ? "" : item.messageId) : "",
			downloadLinks: toDownloadLinkDrafts(item?.downloadLinks),
			infoLinks: toInfoLinkDrafts(item?.infoLinks),
			notes: item?.notes ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const isoCreatedAt = fromDateTimeLocalValue(value.createdAt);

			const normalizedDownloads = normalizeDownloadLinkDrafts(value.downloadLinks);
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);

			let finalImageKeys: string[] = [];
			let newlyUploadedKeys: string[] = [];

			try {
				const uploaded = await uploadPendingAndMerge(async (files) => {
					const formData = new FormData();
					formData.set("channel", channel);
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
				createdAt: isoCreatedAt,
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
						<FieldArraySection
							legend={`Download links (${dlField.state.value.length})`}
							addLabel="Add link"
							onAdd={() =>
								dlField.pushValue({
									key: crypto.randomUUID(),
									label: "",
									url: "",
								})
							}
							count={dlField.state.value.length}
							emptyText="No download links."
						>
							{dlField.state.value.map((link, idx) => (
								<div key={link.key} className="flex flex-col gap-1">
									<div className="grid grid-cols-[1fr_auto] items-start gap-1.5 sm:grid-cols-[auto_1fr_9rem_auto]">
										<form.Subscribe
											selector={(s) => s.values.downloadLinks[idx]?.url ?? ""}
										>
											{(currentUrl) => (
												<DownloadHostPreview url={currentUrl} />
											)}
										</form.Subscribe>

										<form.AppField
											name={`downloadLinks[${idx}].url`}
											validators={{
												onChange: ({ value }) =>
													validateDownloadLinkUrl(
														value,
														form.getFieldValue(
															`downloadLinks[${idx}].label`,
														) ?? "",
													),
											}}
										>
											{(urlField) => (
												<urlField.InlineTextField
													type="url"
													placeholder="https://mega.nz/..."
													ariaLabel={`Download link ${idx + 1} URL`}
													autoCorrect="off"
													autoCapitalize="none"
													spellCheck={false}
													required
												/>
											)}
										</form.AppField>

										<form.AppField name={`downloadLinks[${idx}].label`}>
											{(labelField) => (
												<labelField.InlineTextField
													placeholder="Label (optional)"
													ariaLabel={`Download link ${idx + 1} label`}
												/>
											)}
										</form.AppField>

										<RemoveRowButton
											ariaLabel={`Remove download link ${idx + 1}`}
											title="Remove link"
											onClick={() => dlField.removeValue(idx)}
										/>
									</div>
								</div>
							))}
						</FieldArraySection>
					)}
				</form.Field>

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

				<form.Subscribe selector={(s) => s.isSubmitting}>
					{(isSubmitting) => (
						<SharingCoverManager
							fileInputId={fileInputId}
							images={images}
							disabled={isSubmitting || isUploading}
							onFilesSelected={(files) => handleFilesSelected(files, setServerError)}
							onMoveImage={moveImage}
							onRemoveImage={removeImage}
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
			</div>

			<form.AppForm>
				<form.FormDialogFooter
					onClose={onClose}
					label={isEdit ? "Save changes" : "Create release"}
					pendingLabel={
						isUploading ? "Uploading images..." : isEdit ? "Saving..." : "Creating..."
					}
					isPending={isUploading}
				/>
			</form.AppForm>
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
	const deleteMutation = useConfirmActionMutation({
		mutationFn: async (id: number) => deleteSharedRelease({ data: { id, channel } }),
		invalidateKeys: [["sharedReleases", channel]],
		successMessage: () => `Deleted ${item?.title ?? "release"}`,
		errorMessage: "Failed to delete release.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={item !== null}
			onClose={onClose}
			title="Delete release"
			description={
				<>
					Permanently delete{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">{item?.title}</code>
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
