const NAV_ORDER_STORAGE_KEY = "dcidxr:nav-order";

const listeners = new Set<() => void>();

export function subscribeNavOrder(listener: () => void) {
	listeners.add(listener);
	const handleStorage = (event: StorageEvent) => {
		if (event.key === null || event.key === NAV_ORDER_STORAGE_KEY) {
			listener();
		}
	};
	window.addEventListener("storage", handleStorage);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", handleStorage);
	};
}

export function getNavOrderSnapshot(): string | null {
	try {
		return localStorage.getItem(NAV_ORDER_STORAGE_KEY);
	} catch {
		return null;
	}
}

export function getServerNavOrderSnapshot(): string | null {
	return null;
}

export function parseNavOrder(raw: string | null): string[] {
	try {
		const parsed: unknown = raw ? JSON.parse(raw) : null;
		if (Array.isArray(parsed) && parsed.every((k) => typeof k === "string")) return parsed;
	} catch {
		// ignore corrupt storage
	}
	return [];
}

export function saveNavOrder(order: readonly string[]) {
	try {
		localStorage.setItem(NAV_ORDER_STORAGE_KEY, JSON.stringify(order));
	} catch {
		// ignore storage failures
	}
	listeners.forEach((l) => l());
}

export function applyNavOrder<T extends { key: string }>(
	items: readonly T[],
	order: readonly string[],
): T[] {
	const rank = (key: string) => {
		const i = order.indexOf(key);
		return i === -1 ? Number.MAX_SAFE_INTEGER : i;
	};
	return [...items].sort((a, b) => rank(a.key) - rank(b.key));
}
