import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "dcidxr:show-covers";
const CHANGE_EVENT = "dcidxr:show-covers-change";

function getSnapshot(): boolean {
	try {
		return window.localStorage.getItem(STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

function getServerSnapshot(): boolean {
	return false;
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

export function useShowCovers(): readonly [boolean, (next: boolean) => void] {
	const showCovers = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

	const setShowCovers = useCallback((next: boolean) => {
		try {
			window.localStorage.setItem(STORAGE_KEY, String(next));
		} catch {
			// Ignore storage quota / privacy mode errors
		}
		window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
	}, []);

	return [showCovers, setShowCovers] as const;
}
