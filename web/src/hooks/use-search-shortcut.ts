import { type RefObject, useEffect } from "react";

export function useSearchShortcut(inputRef: RefObject<HTMLInputElement | null>) {
	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.key === "k" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				inputRef.current?.focus();
			}
		};

		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [inputRef]);
}
