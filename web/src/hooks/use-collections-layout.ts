import { useCallback, useSyncExternalStore } from "react";

import type { CollectionsLayout } from "@/types/circle";

const STORAGE_KEY = "dcidxr:collections-layout";
const CHANGE_EVENT = "dcidxr:collections-layout-change";

function parseCollectionsLayout(value: string | null): CollectionsLayout {
	return value === "grid" ? "grid" : "tree";
}

function getSnapshot(): CollectionsLayout {
	try {
		return parseCollectionsLayout(window.localStorage.getItem(STORAGE_KEY));
	} catch {
		return "tree";
	}
}

function getServerSnapshot(): CollectionsLayout {
	return "tree";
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

export function useCollectionsLayout(): readonly [
	CollectionsLayout,
	(next: CollectionsLayout) => void,
] {
	const layout = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

	const setLayout = useCallback((next: CollectionsLayout) => {
		try {
			window.localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// Ignore storage quota / privacy mode errors
		}
		window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
	}, []);

	return [layout, setLayout] as const;
}
