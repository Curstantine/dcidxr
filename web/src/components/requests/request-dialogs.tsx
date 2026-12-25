import { useSelector } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { Checkbox } from "@/components/checkbox";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/field";
import { SharedReleaseCombobox } from "@/components/shared-release-combobox";
import { SharingCoverManager } from "@/components/sharing/sharing-cover-manager";
import {
	FieldArraySection,
	normalizeInfoLinkDrafts,
	RemoveRowButton,
	SHARE_TITLE_TOOLTIP,
	toExistingImageDrafts,
	toInfoLinkDrafts,
	useSharingImageDrafts,
	validateInfoLinkUrl,
} from "@/components/sharing/sharing-form-sections";
import { toast } from "@/components/toast";

import {
	cleanupRequestImages,
	createUploadRequest,
	createUploadRequestInput,
	deleteUploadRequest,
	updateUploadRequest,
	updateUploadRequestInput,
	type UploadRequestItem,
	uploadRequestImages,
} from "@/queries/requests";
import type { SharedReleaseOption } from "@/queries/sharing";

import { FormAlert, useAppForm } from "@/integrations/form";
import { getRequestFormatValueItems } from "@/utils/grammar";

import type { RequestFormatKind } from "@/types/requests";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

export function UploadRequestFormDialog({
	open,
	item,
	userName,
	isAdmin,
	onClose,
}: {
	open: boolean;
	item: UploadRequestItem | null;
	userName: string;
	isAdmin: boolean;
	onClose: () => void;
}) {
	const isEdit = item !== null;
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
			<DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle id={titleId}>
						{isEdit ? "Edit upload request" : "Create upload request"}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? isAdmin
								? "Update request details or manually link/unlink a fulfilling release."
								: "Update your open upload request."
							: "Request a release for the community to upload to #upload-sharing, #ost-sharing, or #misc-sharing."}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<UploadRequestFormInner
						key={item ? `edit-req-${item.id}` : "create-req"}
						titleId={titleId}
						item={item}
						userName={userName}
						isAdmin={isAdmin}
						onClose={onClose}
						onDirtyChange={setIsDirty}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function UploadRequestFormInner({
	titleId,
	item,
	userName,
	isAdmin,
	onClose,
	onDirtyChange,
}: {
	titleId: string;
	item: UploadRequestItem | null;
	userName: string;
	isAdmin: boolean;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const isEdit = item !== null;
	const queryClient = useQueryClient();
	const fileInputId = useId();
	const anonymousCheckboxId = useId();
	const linkedReleaseId = useId();

	const [serverError, setServerError] = useState<string | null>(null);
	const [isAnonymous, setIsAnonymous] = useState<boolean>(item?.isAnonymous ?? false);
	const [linkedRelease, setLinkedRelease] = useState<SharedReleaseOption | null>(() => {
		if (!item?.fulfilledRelease) return null;
		return {
			id: item.fulfilledRelease.id,
			channel: item.fulfilledRelease.channel,
			title: item.fulfilledRelease.title,
			artist: item.fulfilledRelease.artist,
			event: item.fulfilledRelease.event,
			catalog: item.fulfilledRelease.catalog,
			format: item.fulfilledRelease.format,
			formatKind: item.fulfilledRelease.formatKind,
		};
	});

	const {
		images,
		isDirty: areImagesDirty,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	} = useSharingImageDrafts(() => toExistingImageDrafts(item));

	const createMutation = useMutation({
		mutationFn: async (input: z.infer<typeof createUploadRequestInput>) =>
			createUploadRequest({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateUploadRequestInput>) =>
			updateUploadRequest({ data: input }),
	});

	const form = useAppForm({
		defaultValues: {
			title: item?.title ?? "",
			artist: item?.artist ?? "",
			event: item?.event ?? "",
			catalog: item?.catalog ?? "",
			genre: item?.genre ?? "",
			formatKind: (item?.formatKind ?? "any") as string,
			format: item?.format ?? "",
			infoLinks: toInfoLinkDrafts(item?.infoLinks),
			notes: item?.notes ?? "",
		},
		onSubmit: async ({ value }) => {
			setServerError(null);
			const normalizedInfos = normalizeInfoLinkDrafts(value.infoLinks);

			let finalImageKeys: string[] = [];
			let newlyUploadedKeys: string[] = [];

			try {
				const uploaded = await uploadPendingAndMerge(async (files) => {
					const formData = new FormData();
					if (item) {
						formData.set("requestId", String(item.id));
					}
					for (const file of files) {
						formData.append("files", file);
					}
					return await uploadRequestImages({ data: formData });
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
				title: value.title,
				artist: value.artist || null,
				event: value.event || null,
				catalog: value.catalog || null,
				format: value.format || null,
				formatKind: value.formatKind as RequestFormatKind,
				genre: value.genre || null,
				isAnonymous,
				infoLinks: normalizedInfos,
				imageKeys: finalImageKeys,
				notes: value.notes || null,
			};

			try {
				if (isEdit && item) {
					const parsed = updateUploadRequestInput.parse({
						id: item.id,
						...payload,
						...(isAdmin ? { fulfilledReleaseId: linkedRelease?.id ?? null } : {}),
					});
					const saved = await updateMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["uploadRequests"] });
					toast.add({
						type: "success",
						title: `Updated request "${saved.title}"`,
						description: saved.syncQueued ? "Queued search indexing." : undefined,
					});
				} else {
					const parsed = createUploadRequestInput.parse(payload);
					const saved = await createMutation.mutateAsync(parsed);
					await queryClient.invalidateQueries({ queryKey: ["uploadRequests"] });
					toast.add({
						type: "success",
						title: `Created request "${saved.title}"`,
						description: "Queued search indexing.",
					});
				}
				onClose();
			} catch (err) {
				if (newlyUploadedKeys.length > 0) {
					void cleanupRequestImages({ data: { keys: newlyUploadedKeys } }).catch(
						() => {},
					);
				}
				setServerError(err instanceof Error ? err.message : "Failed to save request.");
			}
		},
	});

	const isFormDirty = useSelector(form.store, (state) => state.isDirty);
	const isAnonymousDirty = isAnonymous !== (item?.isAnonymous ?? false);
	const isLinkedReleaseDirty =
		(linkedRelease?.id ?? null) !== (item?.fulfilledRelease?.id ?? null);
	const isDirty = isFormDirty || isAnonymousDirty || isLinkedReleaseDirty || areImagesDirty;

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
							tooltip={SHARE_TITLE_TOOLTIP}
							placeholder="Requested release title"
							autoFocus
							required
						/>
					)}
				</form.AppField>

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
								label="Preferred format"
								items={getRequestFormatValueItems()}
								placeholder="Select format"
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

				{isAdmin && isEdit && (
					<Field className="rounded-md border border-border bg-muted/30 p-2.5">
						<FieldLabel htmlFor={linkedReleaseId}>Fulfilling release</FieldLabel>
						<SharedReleaseCombobox
							id={linkedReleaseId}
							name="fulfilledRelease"
							value={linkedRelease}
							onValueChange={setLinkedRelease}
							placeholder="Search #upload-sharing, #ost-sharing, #misc-sharing..."
							clearable
						/>
						<FieldDescription>
							{linkedRelease
								? "Saving marks this request as fulfilled and links to the selected release."
								: "Leave empty to keep this request open. Clearing an existing link reopens the request."}
						</FieldDescription>
					</Field>
				)}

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
							placeholder="Optional details (specific edition, booklet scans, etc.)..."
							rows={2}
						/>
					)}
				</form.AppField>

				<Field
					orientation="horizontal"
					className="rounded-md border border-border p-2 hover:bg-muted/50 has-data-checked:border-primary/30 has-data-checked:bg-primary/5 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring/50 dark:has-data-checked:border-primary/20 dark:has-data-checked:bg-primary/10"
				>
					<Checkbox
						id={anonymousCheckboxId}
						checked={isAnonymous}
						onCheckedChange={(checked) => setIsAnonymous(checked)}
					/>
					<FieldLabel htmlFor={anonymousCheckboxId} className="w-full cursor-pointer">
						<FieldContent>
							<FieldTitle>Post anonymously</FieldTitle>
							<FieldDescription>
								{isAdmin && item
									? isAnonymous
										? 'Displayed as "Anonymous" publicly. Admins can still see the requester.'
										: `Displayed as "${item.requestedBy?.name ?? "Unknown"}".`
									: isAnonymous
										? 'Displayed as "Anonymous" publicly. Admins can still see your account name.'
										: `Displayed as "${userName}".`}
							</FieldDescription>
						</FieldContent>
					</FieldLabel>
				</Field>
			</div>

			<form.AppForm>
				<form.FormDialogFooter
					onClose={onClose}
					label={isEdit ? "Save changes" : "Post request"}
					pendingLabel={
						isUploading ? "Uploading images..." : isEdit ? "Saving..." : "Posting..."
					}
					isPending={isUploading}
				/>
			</form.AppForm>
		</form>
	);
}

export function DeleteUploadRequestDialog({
	item,
	onClose,
}: {
	item: UploadRequestItem | null;
	onClose: () => void;
}) {
	const mutation = useConfirmActionMutation({
		mutationFn: async (id: number) => deleteUploadRequest({ data: { id } }),
		invalidateKeys: [["uploadRequests"]],
		successMessage: () => `Deleted request "${item?.title ?? "request"}"`,
		errorMessage: "Failed to delete request.",
		onClose,
	});

	return (
		<ConfirmActionDialog
			open={item !== null}
			onClose={onClose}
			title="Delete upload request"
			description={
				<>
					Permanently delete request{" "}
					<code className="bg-accent px-1 py-0.5 text-foreground">{item?.title}</code>?
					This action cannot be undone.
				</>
			}
			confirmLabel="Delete request"
			pendingLabel="Deleting..."
			isPending={mutation.isPending}
			variant="destructive"
			disabled={!item}
			onConfirm={() => item && mutation.mutate(item.id)}
		/>
	);
}
