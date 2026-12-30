import { useCallback, useSyncExternalStore } from "react";

import type { ShareLayout } from "@/types/sharing";

const STORAGE_KEY = "dcidxr:sharing-layout";
const CHANGE_EVENT = "dcidxr:sharing-layout-change";

function parseShareLayout(value: string | null): ShareLayout {
	return value === "grid" ? "grid" : "list";
}

function getSnapshot(): ShareLayout {
	try {
		return parseShareLayout(window.localStorage.getItem(STORAGE_KEY));
	} catch {
		return "list";
	}
}

function getServerSnapshot(): ShareLayout {
	return "list";
}

function subscribe(callback: () => void): () => void {
	const handleStorage = (event: StorageEvent) => {
		if (event.key === null || event.key === STORAGE_KEY) {
			callback();
		}
	};

	const handleCustomChange = () => {
		callback();
	};

	window.addEventListener("storage", handleStorage);
	window.addEventListener(CHANGE_EVENT, handleCustomChange);

	return () => {
		window.removeEventListener("storage", handleStorage);
		window.removeEventListener(CHANGE_EVENT, handleCustomChange);
	};
}

export function useSharingLayout(): readonly [ShareLayout, (next: ShareLayout) => void] {
	const layout = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

	const setLayout = useCallback((next: ShareLayout) => {
		try {
			window.localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// Ignore storage quota / privacy mode errors
		}
		window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
	}, []);

	return [layout, setLayout] as const;
}
