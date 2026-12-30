import { useSyncExternalStore } from "react";

export function createLocalStoragePreference<T>(options: {
	storageKey: string;
	defaultValue: T;
	parse: (raw: string | null) => T;
	serialize?: (value: T) => string;
}): () => readonly [T, (next: T) => void] {
	const { storageKey, defaultValue, parse, serialize = (value: T) => String(value) } = options;
	const listeners = new Set<() => void>();

	const getSnapshot = (): T => {
		try {
			return parse(window.localStorage.getItem(storageKey));
		} catch {
			return defaultValue;
		}
	};

	const getServerSnapshot = (): T => defaultValue;

	const subscribe = (callback: () => void): (() => void) => {
		listeners.add(callback);
		const handleStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === storageKey) {
				callback();
			}
		};
		window.addEventListener("storage", handleStorage);
		return () => {
			listeners.delete(callback);
			window.removeEventListener("storage", handleStorage);
		};
	};

	const setValue = (next: T) => {
		try {
			window.localStorage.setItem(storageKey, serialize(next));
		} catch {
			// Ignore storage quota / privacy mode errors
		}
		for (const listener of listeners) {
			listener();
		}
	};

	return function useLocalStoragePreference(): readonly [T, (next: T) => void] {
		const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
		return [value, setValue] as const;
	};
}
