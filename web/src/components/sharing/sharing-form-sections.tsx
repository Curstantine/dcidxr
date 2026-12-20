import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "@/components/button";
import { DownloadHostIcon } from "@/components/download-host-icon";
import { FieldLegend, FieldSet } from "@/components/field";
import type { ImageDraftItem } from "@/components/sharing/sharing-cover-manager";

import { validateHttpUrl } from "@/utils/form-validators";
import { extractUrlHost } from "@/utils/links";

import { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES_PER_RELEASE } from "@/types/sharing";

export const SHARE_TITLE_TOOLTIP =
	"Primary display heading for the release. Usually the release name.\n\nBracketed event, catalog, and format tags matching the fields below are stripped on display, and Artist / Circle is prepended automatically if omitted.";

export type DownloadLinkDraft = {
	key: string;
	label: string;
	url: string;
};

export type InfoLinkDraft = {
	key: string;
	label: string;
	url: string;
};

export function toExistingImageDrafts(
	item: { imageKeys: string[]; images: string[] } | null,
): ImageDraftItem[] {
	if (!item) return [];
	return item.imageKeys.map((key, idx) => ({
		kind: "existing" as const,
		id: `${key}-${idx}`,
		key,
		url: item.images[idx] ?? key,
	}));
}

export function toDownloadLinkDrafts(
	links: readonly { label?: string | null; url: string }[] | undefined,
): DownloadLinkDraft[] {
	if (!links || links.length === 0) {
		return [{ key: crypto.randomUUID(), label: "", url: "" }];
	}
	return links.map((l) => ({
		key: crypto.randomUUID(),
		label: l.label ?? "",
		url: l.url,
	}));
}

export function toInfoLinkDrafts(
	links: readonly { label: string; url: string }[] | undefined,
): InfoLinkDraft[] {
	if (!links) return [];
	return links.map((l) => ({
		key: crypto.randomUUID(),
		label: l.label,
		url: l.url,
	}));
}

export function validateDownloadLinkUrl(url: string, label: string): string | undefined {
	return validateHttpUrl(
		url,
		label.trim().length > 0
			? "Download URL is required"
			: "Enter a download URL or remove this row",
	);
}

export function validateInfoLinkUrl(url: string): string | undefined {
	return validateHttpUrl(url, "Enter an info URL or remove this row");
}

export function FieldArraySection({
	legend,
	addLabel,
	onAdd,
	emptyText,
	emptyClassName = "text-xs text-muted-foreground",
	count,
	children,
}: {
	legend: string;
	addLabel: string;
	onAdd: () => void;
	emptyText: string;
	emptyClassName?: string;
	count: number;
	children: ReactNode;
}) {
	return (
		<FieldSet className="gap-1.5 rounded-md border border-border p-2">
			<div className="flex items-center justify-between gap-1.5">
				<FieldLegend variant="label" className="mb-0">
					{legend}
				</FieldLegend>
				<Button type="button" size="sm" variant="outline" onClick={onAdd}>
					<span className="iconify size-3 lucide--plus" aria-hidden="true" />
					{addLabel}
				</Button>
			</div>

			{count === 0 ? (
				<p className={emptyClassName}>{emptyText}</p>
			) : (
				<div className="flex flex-col gap-1.5">{children}</div>
			)}
		</FieldSet>
	);
}

export function RemoveRowButton({
	size = "icon-sm",
	disabled,
	ariaLabel,
	title,
	onClick,
}: {
	size?: "icon-xs" | "icon-sm";
	disabled?: boolean;
	ariaLabel: string;
	title: string;
	onClick: () => void;
}) {
	return (
		<Button
			type="button"
			size={size}
			variant="ghost"
			disabled={disabled}
			aria-label={ariaLabel}
			title={title}
			onClick={onClick}
		>
			<span className="iconify lucide--trash-2" aria-hidden="true" />
		</Button>
	);
}

export function DownloadHostPreview({ url }: { url: string }) {
	const hostPreview = extractUrlHost(url);
	return (
		<div className="hidden size-8 items-center justify-center border border-input bg-transparent sm:flex dark:bg-input/30">
			{hostPreview ? (
				<DownloadHostIcon host={hostPreview} />
			) : (
				<span className="text-[10px] text-muted-foreground">?</span>
			)}
		</div>
	);
}

function revokeStagedUrls(items: ImageDraftItem[]) {
	for (const item of items) {
		if (item.kind === "pending") {
			URL.revokeObjectURL(item.previewUrl);
		}
	}
}

export function normalizeDownloadLinkDrafts(links: DownloadLinkDraft[]) {
	return links
		.filter((l) => l.url.trim().length > 0 || l.label.trim().length > 0)
		.map((l) => ({
			label: l.label.trim() || null,
			url: l.url.trim(),
		}));
}

export function normalizeInfoLinkDrafts(links: InfoLinkDraft[]) {
	return links
		.filter((l) => l.url.trim().length > 0 || l.label.trim().length > 0)
		.map((l) => ({
			label: l.label.trim(),
			url: l.url.trim(),
		}));
}

export function useSharingImageDrafts(initialImages: ImageDraftItem[] | (() => ImageDraftItem[])) {
	const [images, setImages] = useState<ImageDraftItem[]>(initialImages);
	const [initialKeys] = useState<string[]>(() =>
		images.map((img) => (img.kind === "existing" ? img.key : img.id)),
	);
	const [isUploading, setIsUploading] = useState(false);
	const imagesRef = useRef<ImageDraftItem[]>([]);

	const isDirty =
		images.length !== initialKeys.length ||
		images.some((img, idx) => img.kind === "pending" || img.key !== initialKeys[idx]);

	useEffect(() => {
		imagesRef.current = images;
	}, [images]);

	useEffect(() => {
		return () => {
			revokeStagedUrls(imagesRef.current);
		};
	}, []);

	const handleFilesSelected = (
		fileList: FileList | null,
		onError: (message: string | null) => void,
	) => {
		if (!fileList || fileList.length === 0) return;

		const nextItems: ImageDraftItem[] = [];
		const incoming = Array.from(fileList);

		if (images.length + incoming.length > MAX_IMAGES_PER_RELEASE) {
			onError(`You can attach at most ${MAX_IMAGES_PER_RELEASE} cover images per release.`);
			return;
		}

		for (const file of incoming) {
			if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
				onError(`Unsupported image format for "${file.name}".`);
				revokeStagedUrls(nextItems);
				return;
			}
			if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
				onError(`"${file.name}" exceeds the 10 MB size limit.`);
				revokeStagedUrls(nextItems);
				return;
			}
			nextItems.push({
				kind: "pending",
				id: crypto.randomUUID(),
				file,
				previewUrl: URL.createObjectURL(file),
			});
		}

		onError(null);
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
			if (target?.kind === "pending") {
				URL.revokeObjectURL(target.previewUrl);
			}
			return prev.filter((img) => img.id !== id);
		});
	};

	const uploadPendingAndMerge = async (
		uploadFn: (files: File[]) => Promise<{ keys: string[] }>,
	): Promise<{ finalImageKeys: string[]; newlyUploadedKeys: string[] }> => {
		const stagedFiles = images.filter(
			(img): img is Extract<ImageDraftItem, { kind: "pending" }> => img.kind === "pending",
		);
		let newlyUploadedKeys: string[] = [];

		if (stagedFiles.length > 0) {
			setIsUploading(true);
			try {
				const uploaded = await uploadFn(stagedFiles.map((s) => s.file));
				newlyUploadedKeys = uploaded.keys;
			} finally {
				setIsUploading(false);
			}
		}

		let uploadIdx = 0;
		const finalImageKeys = images.map((img) => {
			if (img.kind === "existing") return img.key;
			const key = newlyUploadedKeys[uploadIdx];
			uploadIdx += 1;
			return key;
		});

		return { finalImageKeys, newlyUploadedKeys };
	};

	return {
		images,
		isDirty,
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	};
}
