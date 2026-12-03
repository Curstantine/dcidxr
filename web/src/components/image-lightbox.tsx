import { LucideChevronLeft, LucideChevronRight, LucideExternalLink, LucideX } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";

import { Button } from "@/components/button";

type ImageLightboxProps = {
	title: string;
	images: string[];
	index: number;
	open: boolean;
	onIndexChange: (index: number) => void;
	onClose: () => void;
};

export function ImageLightbox({
	title,
	images,
	index,
	open,
	onIndexChange,
	onClose,
}: ImageLightboxProps) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement>(null);

	const total = images.length;
	const safeIndex = total > 0 ? ((index % total) + total) % total : 0;
	const currentImage = total > 0 ? images[safeIndex] : undefined;

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;

		if (open && !dialog.open) {
			dialog.showModal();
		} else if (!open && dialog.open) {
			dialog.close();
		}
	}, [open]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog || typeof HTMLDialogElement === "undefined") return;
		if ("closedBy" in HTMLDialogElement.prototype) return;

		const isOutside = (event: PointerEvent) => {
			const rect = dialog.getBoundingClientRect();
			return (
				event.clientX < rect.left ||
				event.clientX > rect.right ||
				event.clientY < rect.top ||
				event.clientY > rect.bottom
			);
		};

		let pressedOutside = false;
		const handlePointerDown = (event: PointerEvent) => {
			pressedOutside = isOutside(event);
		};
		const handlePointerUp = (event: PointerEvent) => {
			if (pressedOutside && isOutside(event)) {
				dialog.close();
			}
			pressedOutside = false;
		};

		dialog.addEventListener("pointerdown", handlePointerDown);
		dialog.addEventListener("pointerup", handlePointerUp);

		return () => {
			dialog.removeEventListener("pointerdown", handlePointerDown);
			dialog.removeEventListener("pointerup", handlePointerUp);
		};
	}, []);

	const handleStep = (delta: number) => {
		if (total <= 1) return;
		onIndexChange((safeIndex + delta + total) % total);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
		if (total <= 1) return;
		if (event.key === "ArrowLeft") {
			event.preventDefault();
			handleStep(-1);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			handleStep(1);
		}
	};

	const closedByAttr = { closedby: "any" } as Record<string, string>;

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			onClose={onClose}
			onKeyDown={handleKeyDown}
			className="m-auto max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden border border-border bg-popover p-0 text-popover-foreground shadow-xl backdrop:bg-black/80 backdrop:backdrop-blur-xs open:flex"
			{...closedByAttr}
		>
			{open && currentImage && (
				<>
					<header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
						<h1 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">
							{title}
						</h1>
						<div className="flex shrink-0 items-center gap-2">
							{total > 1 && (
								<span className="text-xs text-muted-foreground tabular-nums">
									{safeIndex + 1} / {total}
								</span>
							)}
							<Button
								type="button"
								size="sm"
								variant="ghost"
								nativeButton={false}
								render={
									<a
										href={currentImage}
										target="_blank"
										rel="noopener noreferrer"
									/>
								}
							>
								<LucideExternalLink className="size-3" />
								Open original
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								autoFocus
								aria-label="Close"
								onClick={() => dialogRef.current?.close()}
							>
								<LucideX />
							</Button>
						</div>
					</header>

					<div className="relative flex min-h-48 flex-1 items-center justify-center bg-black/40 p-2 sm:p-4">
						{total > 1 && (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label="Previous image"
								onClick={() => handleStep(-1)}
								className="absolute left-2 z-10 opacity-85 hover:opacity-100"
							>
								<LucideChevronLeft />
							</Button>
						)}

						<img
							src={currentImage}
							alt={
								total > 1 ? `${title} (image ${safeIndex + 1} of ${total})` : title
							}
							className="max-h-[75dvh] max-w-full object-contain"
						/>

						{total > 1 && (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label="Next image"
								onClick={() => handleStep(1)}
								className="absolute right-2 z-10 opacity-85 hover:opacity-100"
							>
								<LucideChevronRight />
							</Button>
						)}
					</div>

					{total > 1 && (
						<div className="flex gap-1.5 overflow-x-auto border-t border-border bg-background/60 p-2">
							{images.map((url, idx) => (
								<button
									key={url}
									type="button"
									aria-label={`View image ${idx + 1} of ${total}`}
									aria-current={idx === safeIndex ? "true" : undefined}
									onClick={() => onIndexChange(idx)}
									className={`size-12 shrink-0 cursor-pointer overflow-hidden border bg-muted transition-opacity focus-visible:outline-2 focus-visible:outline-ring ${
										idx === safeIndex
											? "border-foreground ring-2 ring-ring"
											: "border-border opacity-60 hover:opacity-100"
									}`}
								>
									<img
										src={url}
										alt=""
										loading="lazy"
										decoding="async"
										className="size-full object-cover"
									/>
								</button>
							))}
						</div>
					)}
				</>
			)}
		</dialog>
	);
}
