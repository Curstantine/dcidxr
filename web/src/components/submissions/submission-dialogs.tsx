import { useSelector } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { Checkbox } from "@/components/checkbox";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/field";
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
import { Textarea } from "@/components/textarea";
import { toast } from "@/components/toast";

import type { UploadRequestItem } from "@/queries/requests";
import {
	approveSharedReleaseSubmission,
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

import { FormAlert, useAppForm } from "@/integrations/form";
import {
	getRequestFormatLabel,
	getShareChannelTag,
	SHARE_CHANNEL_VALUE_ITEMS,
	getShareFormatValueItems,
} from "@/utils/grammar";

import type { ShareChannel, ShareFormatKind } from "@/types/sharing";
import type * as z from "zod/mini";

import { useConfirmActionMutation } from "@/hooks/use-confirm-action-mutation";

export function SubmitReleaseDialog({
	open,
	onClose,
	initialChannel = "upload",
	item = null,
	fulfillingRequest = null,
	userName,
	isAdmin = false,
}: {
	open: boolean;
	onClose: () => void;
	initialChannel?: ShareChannel;
	item?: SubmissionItem | null;
	fulfillingRequest?: UploadRequestItem | null;
	userName: string;
	isAdmin?: boolean;
}) {
	const isEdit = item !== null;
	const isFulfilling = fulfillingRequest !== null;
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
						{isFulfilling
							? "Fulfill upload request"
							: isEdit
								? "Edit pending submission"
								: "Submit release for approval"}
					</DialogTitle>
					<DialogDescription>
						{isFulfilling
							? "Submit a release to any sharing channel. Once approved, the request will be marked fulfilled."
							: isEdit
								? isAdmin
									? "Update this pending submission before approving or rejecting it."
									: "Update your pending submission before an admin reviews it."
								: "Submitted releases are reviewed by an admin before appearing on the channel page."}
					</DialogDescription>
				</DialogHeader>

				{open && (
					<SubmitReleaseFormInner
						key={
							item
								? `edit-sub-${item.id}`
								: fulfillingRequest
									? `fulfill-sub-${fulfillingRequest.id}`
									: `create-sub-${initialChannel}`
						}
						titleId={titleId}
						initialChannel={initialChannel}
						item={item}
						fulfillingRequest={fulfillingRequest}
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

function SubmitReleaseFormInner({
	titleId,
	initialChannel,
	item,
	fulfillingRequest,
	userName,
	isAdmin,
	onClose,
	onDirtyChange,
}: {
	titleId: string;
	initialChannel: ShareChannel;
	item: SubmissionItem | null;
	fulfillingRequest: UploadRequestItem | null;
	userName: string;
	isAdmin: boolean;
	onClose: () => void;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const isEdit = item !== null;
	const queryClient = useQueryClient();
	const fileInputId = useId();
	const anonymousCheckboxId = useId();

	const [serverError, setServerError] = useState<string | null>(null);
	const [isAnonymous, setIsAnonymous] = useState<boolean>(item?.isAnonymous ?? false);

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
		mutationFn: async (input: z.infer<typeof createSharedReleaseSubmissionInput>) =>
			createSharedReleaseSubmission({ data: input }),
	});

	const updateMutation = useMutation({
		mutationFn: async (input: z.infer<typeof updateSharedReleaseSubmissionInput>) =>
			updateSharedReleaseSubmission({ data: input }),
	});

	const initialFormatKind =
		item?.formatKind ??
		(fulfillingRequest && fulfillingRequest.formatKind !== "any"
			? fulfillingRequest.formatKind
			: "lossless");

	const form = useAppForm({
		defaultValues: {
			channel: (item?.channel ?? initialChannel) as string,
			title: item?.title ?? fulfillingRequest?.title ?? "",
			artist: item?.artist ?? fulfillingRequest?.artist ?? "",
			event: item?.event ?? fulfillingRequest?.event ?? "",
			catalog: item?.catalog ?? fulfillingRequest?.catalog ?? "",
			genre: item?.genre ?? fulfillingRequest?.genre ?? "",
			formatKind: initialFormatKind as string,
			format: item?.format ?? fulfillingRequest?.format ?? "",
			downloadLinks: toDownloadLinkDrafts(item?.downloadLinks),
			infoLinks: toInfoLinkDrafts(item?.infoLinks ?? fulfillingRequest?.infoLinks),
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
					const parsed = createSharedReleaseSubmissionInput.parse({
						...payload,
						...(fulfillingRequest ? { requestId: fulfillingRequest.id } : {}),
					});
					const saved = await createMutation.mutateAsync(parsed);
					await Promise.all([
						queryClient.invalidateQueries({ queryKey: ["submissions"] }),
						...(fulfillingRequest
							? [queryClient.invalidateQueries({ queryKey: ["uploadRequests"] })]
							: []),
					]);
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

	const isFormDirty = useSelector(form.store, (state) => state.isDirty);
	const isAnonymousDirty = isAnonymous !== (item?.isAnonymous ?? false);
	const isDirty = isFormDirty || isAnonymousDirty || areImagesDirty;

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

				{isAdmin && item && (
					<div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs">
						<span className="text-muted-foreground">Submitted by:</span>
						<span className="font-medium text-foreground">
							{item.submittedBy
								? `${item.submittedBy.name}${item.submittedBy.email ? ` (${item.submittedBy.email})` : ""}`
								: "Deleted user"}
						</span>
						{item.isAnonymous && <Badge variant="outline">Requested Anonymous</Badge>}
					</div>
				)}

				<FormAlert error={serverError} />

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

				<form.Field name="downloadLinks" mode="array">
					{(dlField) => (
						<FieldArraySection
							legend={`Download links (${dlField.state.value.length}) *`}
							addLabel="Add link"
							onAdd={() =>
								dlField.pushValue({
									key: crypto.randomUUID(),
									label: "",
									url: "",
								})
							}
							count={dlField.state.value.length}
							emptyText="At least one download link is required."
							emptyClassName="text-xs text-destructive"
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
											disabled={dlField.state.value.length <= 1}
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
										? 'The published release will be credited to "Anonymous" upon approval.'
										: `The published release will be credited to "${item.submittedBy?.name ?? "Unknown"}" upon approval.`
									: isAnonymous
										? 'The published release will be credited to "Anonymous". Admins can still see your account name during review.'
										: `The published release will be credited to "${userName}".`}
							</FieldDescription>
						</FieldContent>
					</FieldLabel>
				</Field>
			</div>

			<form.AppForm>
				<form.FormDialogFooter
					onClose={onClose}
					label={isEdit ? "Save changes" : "Submit for approval"}
					pendingLabel={
						isUploading ? "Uploading images..." : isEdit ? "Saving..." : "Submitting..."
					}
					isPending={isUploading}
				/>
			</form.AppForm>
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
	const mutation = useConfirmActionMutation({
		mutationFn: async (target: SubmissionItem) =>
			approveSharedReleaseSubmission({
				data: {
					id: target.id,
					channel: target.channel,
					title: target.title,
					artist: target.artist,
					event: target.event,
					catalog: target.catalog,
					format: target.format,
					formatKind: target.formatKind,
					genre: target.genre,
					authorName: target.isAnonymous
						? "Anonymous"
						: (target.submittedBy?.name ?? null),
					createdAt: new Date().toISOString(),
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
		invalidateKeys: (_target, saved) => [
			["submissions"],
			["sharedReleases", saved.channel],
			...(saved.fulfilledRequestId ? [["uploadRequests"]] : []),
		],
		successMessage: (_target, saved) =>
			saved.fulfilledRequestId
				? `Approved "${saved.title}" to ${getShareChannelTag(saved.channel)} & fulfilled request`
				: `Approved & published "${saved.title}" to ${getShareChannelTag(saved.channel)}`,
		successDescription: (_target, saved) =>
			saved.hasPendingLinks ? "Queued link check and indexing." : "Queued search indexing.",
		errorMessage: "Failed to approve submission.",
		onClose,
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
						<code className="bg-accent px-1 py-0.5 text-foreground">{item.title}</code>{" "}
						to{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">
							{getShareChannelTag(item.channel)}
						</code>{" "}
						as{" "}
						<span className="font-medium text-foreground">
							{item.isAnonymous ? "Anonymous" : (item.submittedBy?.name ?? "Unknown")}
						</span>
						{item.uploadRequest?.status === "open" ? (
							<>
								{" "}
								and mark request{" "}
								<code className="bg-accent px-1 py-0.5 text-foreground">
									{item.uploadRequest.title}
								</code>{" "}
								as fulfilled
							</>
						) : null}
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

	const handleClose = () => {
		setReviewNote("");
		setError(null);
		onClose();
	};

	const mutation = useMutation({
		mutationFn: async (input: z.infer<typeof rejectSharedReleaseSubmissionInput>) =>
			rejectSharedReleaseSubmission({ data: input }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["submissions"] });
			toast.add({
				type: "success",
				title: `Rejected "${item?.title ?? "submission"}"`,
			});
			handleClose();
		},
		onError: (err) => {
			setError(err instanceof Error ? err.message : "Failed to reject submission.");
		},
	});

	return (
		<Dialog
			open={item !== null}
			preventDismiss={reviewNote.length > 0}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					handleClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Reject submission</DialogTitle>
					<DialogDescription>
						Reject{" "}
						<code className="bg-accent px-1 py-0.5 text-foreground">{item?.title}</code>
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
					<FormAlert error={error} />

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
							onClick={handleClose}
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
					<code className="bg-accent px-1 py-0.5 text-foreground">{item?.title}</code>?
					This action cannot be undone.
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
