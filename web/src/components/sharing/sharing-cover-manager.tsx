import { cn } from "cn";

import { m } from "@/paraglide/messages";

import { Button, buttonVariants } from "@/components/button";
import { FieldLegend, FieldSet } from "@/components/field";

import { ALLOWED_IMAGE_ACCEPT, MAX_IMAGES_PER_RELEASE } from "@/types/sharing";

export type ImageDraftItem =
	| { id: string; kind: "existing"; key: string; url: string }
	| { id: string; kind: "pending"; file: File; previewUrl: string };

export function SharingCoverManager({
	fileInputId,
	images,
	disabled,
	onFilesSelected,
	onMoveImage,
	onRemoveImage,
}: {
	fileInputId: string;
	images: ImageDraftItem[];
	disabled: boolean;
	onFilesSelected: (files: FileList | null) => void;
	onMoveImage: (index: number, direction: -1 | 1) => void;
	onRemoveImage: (id: string) => void;
}) {
	const isLimitReached = images.length >= MAX_IMAGES_PER_RELEASE || disabled;

	return (
		<FieldSet className="gap-1.5 rounded-md border border-border p-2">
			<div className="flex items-center justify-between gap-1.5">
				<FieldLegend variant="label" className="mb-0">
					{m.sharing_cover_images_heading({
						count: images.length,
						max: MAX_IMAGES_PER_RELEASE,
					})}
				</FieldLegend>
				<div className="relative">
					<input
						id={fileInputId}
						type="file"
						accept={ALLOWED_IMAGE_ACCEPT}
						multiple
						disabled={isLimitReached}
						onChange={(e) => {
							onFilesSelected(e.target.files);
							e.target.value = "";
						}}
						className="peer sr-only"
					/>
					<label
						htmlFor={fileInputId}
						className={cn(
							buttonVariants({ variant: "outline", size: "sm" }),
							"cursor-pointer peer-focus-visible:border-ring peer-focus-visible:ring-1 peer-focus-visible:ring-ring/50 peer-disabled:pointer-events-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
						)}
					>
						<span className="iconify size-3 lucide--image-plus" aria-hidden="true" />
						{m.sharing_upload_images()}
					</label>
				</div>
			</div>

			<p className="text-xs leading-snug font-normal text-muted-foreground">
				{m.sharing_upload_images_hint()}
			</p>

			{images.length > 0 && (
				<div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
					{images.map((img, idx) => {
						const src = img.kind === "existing" ? img.url : img.previewUrl;
						return (
							<div
								key={img.id}
								className="relative flex flex-col gap-0.5 rounded-md border border-border bg-muted/20 p-1"
							>
								<div className="aspect-square w-full overflow-hidden rounded-md bg-muted">
									<img
										src={src}
										alt={m.sharing_cover_alt({ index: idx + 1 })}
										loading="lazy"
										decoding="async"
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
											aria-label={m.sharing_move_cover_left_aria({
												index: idx + 1,
											})}
											title={m.sharing_move_left()}
											onClick={() => onMoveImage(idx, -1)}
										>
											<span
												className="iconify lucide--chevron-left"
												aria-hidden="true"
											/>
										</Button>
										<Button
											type="button"
											size="icon-xs"
											variant="ghost"
											disabled={idx === images.length - 1}
											aria-label={m.sharing_move_cover_right_aria({
												index: idx + 1,
											})}
											title={m.sharing_move_right()}
											onClick={() => onMoveImage(idx, 1)}
										>
											<span
												className="iconify lucide--chevron-right"
												aria-hidden="true"
											/>
										</Button>
									</div>
									<Button
										type="button"
										size="icon-xs"
										variant="ghost"
										aria-label={m.sharing_remove_cover_aria({ index: idx + 1 })}
										title={m.common_remove()}
										className="text-destructive hover:text-destructive"
										onClick={() => onRemoveImage(img.id)}
									>
										<span className="iconify lucide--x" aria-hidden="true" />
									</Button>
								</div>
							</div>
						);
					})}
				</div>
			)}
		</FieldSet>
	);
}
