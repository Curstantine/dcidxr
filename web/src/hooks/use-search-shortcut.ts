import { type RefObject, useEffect } from "react";

export function useSearchShortcut(inputRef: RefObject<HTMLInputElement | null>) {
	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (
				e.key.toLowerCase() === "k" &&
				(e.ctrlKey || e.metaKey) &&
				!e.shiftKey &&
				!e.altKey
			) {
				if (document.querySelector('dialog[open], [role="dialog"]')) {
					return;
				}
				e.preventDefault();
				inputRef.current?.focus();
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [inputRef]);
}
