import { cn } from "cn";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";

import { useCachedImageLoad } from "@/hooks/use-cached-image";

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
	const { imgRef, isLoaded, handleLoadOrError } = useCachedImageLoad(open ? currentImage : null);
	const isLoading = Boolean(open && currentImage && !isLoaded);

	useEffect(() => {
		if (!open || total <= 1) return;
		const prevSrc = images[(safeIndex - 1 + total) % total];
		const nextSrc = images[(safeIndex + 1) % total];
		for (const src of [prevSrc, nextSrc]) {
			if (src && src !== currentImage) {
				const preloader = new Image();
				preloader.src = src;
			}
		}
	}, [open, total, safeIndex, images, currentImage]);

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
			className="m-auto max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-border bg-popover p-0 text-popover-foreground shadow-xl backdrop:bg-black/10 backdrop:backdrop-blur-xs open:flex"
			{...closedByAttr}
		>
			{open && currentImage && (
				<>
					<header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
						<h2 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">
							{title}
						</h2>
						<div className="flex shrink-0 items-center gap-2">
							{total > 1 && (
								<span
									aria-live="polite"
									className="text-xs text-muted-foreground tabular-nums"
								>
									{safeIndex + 1} / {total}
								</span>
							)}
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								autoFocus
								aria-label={m.common_close()}
								onClick={() => dialogRef.current?.close()}
							>
								<span className="iconify lucide--x" aria-hidden="true" />
							</Button>
						</div>
					</header>

					<div className="relative flex min-h-48 flex-1 items-center justify-center bg-black/40 p-2 sm:p-4">
						{total > 1 && (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label={m.lightbox_previous_image()}
								onClick={() => handleStep(-1)}
								className="absolute left-2 z-10 opacity-85 hover:opacity-100"
							>
								<span className="iconify lucide--chevron-left" aria-hidden="true" />
							</Button>
						)}

						{isLoading && (
							<div
								className="pointer-events-none absolute inset-0 flex items-center justify-center"
								aria-hidden="true"
							>
								<span
									className="iconify size-6 animate-spin text-muted-foreground lucide--loader-2"
									aria-hidden="true"
								/>
							</div>
						)}

						<img
							key={currentImage}
							ref={imgRef}
							src={currentImage}
							alt={
								total > 1
									? m.lightbox_image_alt({ title, index: safeIndex + 1, total })
									: title
							}
							decoding="async"
							fetchPriority="high"
							onLoad={handleLoadOrError}
							onError={handleLoadOrError}
							className={cn(
								"max-h-[75dvh] max-w-full rounded-md object-contain transition-opacity duration-150",
								isLoading ? "opacity-0" : "opacity-100",
							)}
						/>

						{total > 1 && (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label={m.lightbox_next_image()}
								onClick={() => handleStep(1)}
								className="absolute right-2 z-10 opacity-85 hover:opacity-100"
							>
								<span
									className="iconify lucide--chevron-right"
									aria-hidden="true"
								/>
							</Button>
						)}
					</div>

					{total > 1 && (
						<div className="flex gap-1.5 overflow-x-auto border-t border-border bg-background/60 p-2">
							{images.map((url, idx) => (
								<button
									key={`${url}-${idx}`}
									type="button"
									aria-label={m.lightbox_view_image_aria({
										index: idx + 1,
										total,
									})}
									aria-current={idx === safeIndex ? "true" : undefined}
									onClick={() => onIndexChange(idx)}
									className={cn(
										`size-12 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-muted transition-opacity focus-visible:outline-2 focus-visible:outline-ring`,
										idx === safeIndex
											? "border-foreground ring-2 ring-ring"
											: "border-border opacity-60 hover:opacity-100",
									)}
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
