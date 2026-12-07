import { useEffect, useRef, useState } from "react";

import {
	type ImageDraftItem,
	MAX_SHARING_IMAGES,
} from "@/components/sharing/sharing-cover-manager";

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

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/avif",
]);

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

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
	const [isUploading, setIsUploading] = useState(false);
	const imagesRef = useRef<ImageDraftItem[]>([]);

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

		if (images.length + incoming.length > MAX_SHARING_IMAGES) {
			onError(`You can attach at most ${MAX_SHARING_IMAGES} cover images per release.`);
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
		isUploading,
		handleFilesSelected,
		moveImage,
		removeImage,
		uploadPendingAndMerge,
	};
}
