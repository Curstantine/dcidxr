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
import { SharingCoverManager } from "@/components/sharing/sharing-cover-manager";
import {
	DownloadHostPreview,
	FieldArraySection,
	normalizeDownloadLinkDrafts,
	normalizeInfoLinkDrafts,
	RemoveRowButton,
	SHARE_TITLE_TOOLTIP,
	toDownloadLinkDrafts,
	toExistingImageDrafts,
	toInfoLinkDrafts,
	useSharingImageDrafts,
	validateDownloadLinkUrl,
	validateInfoLinkUrl,
} from "@/components/sharing/sharing-form-sections";
import { toast } from "@/components/toast";

import type { UploadRequestItem } from "@/queries/requests";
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
import { toDateTimeLocalValue } from "@/utils/date";
import {
	getRequestFormatLabel,
	getShareChannelTag,
	SHARE_CHANNEL_VALUE_ITEMS,
	getShareFormatValueItems,
} from "@/utils/grammar";

import type { ShareChannel, ShareFormatKind } from "@/types/sharing";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

type SharingItem = FetchSharingShape["releases"][number];

export function SharedReleaseFormDialog({
	channel,
	item,
	allowChannelSelect = false,
	fulfillingRequest = null,
	open,
	onClose,
}: {
	channel: ShareChannel;
	item: SharingItem | null;
	allowChannelSelect?: boolean;
	fulfillingRequest?: UploadRequestItem | null;
	open: boolean;
	onClose: () => void;
}) {
	const isEdit = item !== null;
	const isFulfilling = fulfillingRequest !== null;
	const titleId = useId();
	const channelTag = getShareChannelTag(channel);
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
			<DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle id={titleId}>
						{isFulfilling
							? "Fulfill upload request"
							: isEdit
								? `Edit ${channelTag} release`
								: `Add ${channelTag} release`}
					</DialogTitle>
					<DialogDescription>
						{isFulfilling
							? "Publish a release to any sharing channel and mark the linked request fulfilled."
							: isEdit
								? "Update release metadata, links, and cover images."
								: `Create a new release entry in ${channelTag}.`}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<SharedReleaseFormInner
						key={
							item
								? `edit-${item.id}`
								: fulfillingRequest
									? `fulfill-${fulfillingRequest.id}`
									: "create"
						}
						titleId={titleId}
						channel={channel}
						allowChannelSelect={allowChannelSelect || isFulfilling}
						fulfillingRequest={fulfillingRequest}
						item={item}
						onClose={onClose}
						onDirtyChange={setIsDirty}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SharedReleaseFormInner({
	titleId,
	channel,
	allowChannelSelect,
	fulfillingRequest,
	item,
	onClose,
	onDirtyChange,
}: {
	titleId: string;
	channel: ShareChannel;
	allowChannelSelect: boolean;
	fulfillingRequest: UploadRequestItem | null;
	item: SharingItem | null;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const isEdit = item !== null;
	const isMessageLocked = Boolean(item?.messageId);
	const queryClient = useQueryClient();
	const fileInputId = useId();

	const [serverError, setServerError] = useState<string | null>(null);
	const {
		images,
		isDirty: areImagesDirty,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	} = useSharingImageDrafts(() => toExistingImageDrafts(item ?? fulfillingRequest));

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createSharedReleaseInput>) =>
			createSharedRelease({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateSharedReleaseInput>) =>
			updateSharedRelease({ data: input }),
	});

	const initialFormatKind =
		item?.formatKind ??
		(fulfillingRequest && fulfillingRequest.formatKind !== "any"
			? fulfillingRequest.formatKind
			: "lossless");

	const form = useAppForm({
		defaultValues: {
			channel: channel as string,
			title: item?.title ?? fulfillingRequest?.title ?? "",
			artist: item?.artist ?? fulfillingRequest?.artist ?? "",
			event: item?.event ?? fulfillingRequest?.event ?? "",
			catalog: item?.catalog ?? fulfillingRequest?.catalog ?? "",
			genre: item?.genre ?? fulfillingRequest?.genre ?? "",
			formatKind: initialFormatKind as string,
			format: item?.format ?? fulfillingRequest?.format ?? "",
			authorName: item?.authorName ?? "",
			createdAt: item ? toDateTimeLocalValue(item.createdAt) : toDateTimeLocalValue(),
			messageId: item?.messageId ?? "",
			downloadLinks: toDownloadLinkDrafts(item?.downloadLinks),
			infoLinks: toInfoLinkDrafts(item?.infoLinks ?? fulfillingRequest?.infoLinks),
			notes: item?.notes ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const targetChannel = (allowChannelSelect ? value.channel : channel) as ShareChannel;

			const normalizedDownloads = normalizeDownloadLinkDrafts(value.downloadLinks);
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);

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
				channel: targetChannel,
				title: value.title,
				artist: value.artist || null,
				event: value.event || null,
				catalog: value.catalog || null,
				format: value.format || null,
				formatKind: value.formatKind as ShareFormatKind,
				genre: value.genre || null,
				authorName: value.authorName || null,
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
					await queryClient.invalidateQueries({
						queryKey: ["sharedReleases", targetChannel],
					});
					toast.add({
						type: "success",
						title: `Updated ${saved.title}`,
						description: saved.hasPendingLinks
							? "Queued link check and indexing."
							: "Queued search indexing.",
					});
				} else {
					const parsed = createSharedReleaseInput.parse({
						...payload,
						...(fulfillingRequest ? { fulfillRequestId: fulfillingRequest.id } : {}),
					});
					const saved = await createMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({
							queryKey: ["sharedReleases", targetChannel],
						}),
						...(fulfillingRequest
							? [queryClient.invalidateQueries({ queryKey: ["uploadRequests"] })]
							: []),
					]);
					toast.add({
						type: "success",
						title: fulfillingRequest
							? `Published ${saved.title} & fulfilled request`
							: `Created ${saved.title}`,
						description: saved.hasPendingLinks
							? "Queued link check and indexing."
							: "Queued search indexing.",
					});
				}
				onClose();
			} catch (err) {
				if (newlyUploadedKeys.length > 0) {
					void cleanupSharingImages({
						data: { channel: targetChannel, keys: newlyUploadedKeys },
					}).catch(() => {});
				}
				setServerError(err instanceof Error ? err.message : "Failed to save release.");
			}
		},
	});

	const isFormDirty = useSelector(form.store, (state) => state.isDirty);
	const isDirty = isFormDirty || areImagesDirty;

	useEffect(() => {
		onDirtyChange(isDirty);
		return () => onDirtyChange(false);
	}, [isDirty, onDirtyChange]);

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
				{fulfillingRequest && (
					<div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-muted-foreground">Fulfilling request:</span>
							<span className="font-medium text-foreground">
								{fulfillingRequest.title}
							</span>
							<span className="text-muted-foreground">
								(
								{fulfillingRequest.format ??
									getRequestFormatLabel(fulfillingRequest.formatKind)}
								)
							</span>
						</div>
						{fulfillingRequest.notes && (
							<p className="whitespace-pre-line text-muted-foreground">
								{fulfillingRequest.notes}
							</p>
						)}
					</div>
				)}

				<FormAlert error={serverError} />

				{allowChannelSelect ? (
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
									tooltip={SHARE_TITLE_TOOLTIP}
									placeholder="Release title"
									autoFocus
									required
								/>
							)}
						</form.AppField>
					</div>
				) : (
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
								tooltip={SHARE_TITLE_TOOLTIP}
								placeholder="Release title"
								autoFocus
								required
							/>
						)}
					</form.AppField>
				)}

				<form.AppField name="artist">
					{(field) => <field.TextField label="Artist / Circle" placeholder="Optional" />}
				</form.AppField>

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
								items={getShareFormatValueItems()}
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

					<form.AppField name="createdAt">
						{(field) => (
							<field.TextField label="Created at" type="datetime-local" readOnly />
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
								placeholder="Blank for manual"
								inputMode="numeric"
								readOnly={isMessageLocked}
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
									<div className="grid grid-cols-[1fr_auto] items-center gap-1.5 sm:grid-cols-[auto_1fr_9rem_auto]">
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
