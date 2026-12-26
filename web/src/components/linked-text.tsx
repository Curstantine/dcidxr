import { cn } from "cn";

import { renderTextWithLinks } from "@/utils/links";

export function LinkedText({ text, className }: { text: string | null; className?: string }) {
	if (!text) return null;

	return (
		<p
			className={cn(
				"mt-2 border-t border-border/60 pt-2 text-xs whitespace-pre-line text-muted-foreground sm:text-sm",
				className,
			)}
		>
			{renderTextWithLinks(text)}
		</p>
	);
}
