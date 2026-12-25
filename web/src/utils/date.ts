import { getLocale, type Locale } from "@/paraglide/runtime";

const mediumDateCache = new Map<Locale, Intl.DateTimeFormat>();
const monthYearCache = new Map<Locale, Intl.DateTimeFormat>();

function getMediumDateFormatter(locale: Locale): Intl.DateTimeFormat {
	let formatter = mediumDateCache.get(locale);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, {
			dateStyle: "medium",
			timeZone: "UTC",
		});
		mediumDateCache.set(locale, formatter);
	}
	return formatter;
}

function getMonthYearFormatter(locale: Locale): Intl.DateTimeFormat {
	let formatter = monthYearCache.get(locale);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, {
			month: "short",
			year: "numeric",
			timeZone: "UTC",
		});
		monthYearCache.set(locale, formatter);
	}
	return formatter;
}

export function formatMediumDate(value: Date | string): string {
	return formatDateDisplay(value).label;
}

export function formatDateDisplay(value: Date | string): { iso: string; label: string } {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		return { iso: "", label: "" };
	}
	return {
		iso: date.toISOString(),
		label: getMediumDateFormatter(getLocale()).format(date),
	};
}

export function formatMonthLabel(monthKey: string): string {
	const [y, m] = monthKey.split("-").map(Number);
	if (!y || !m) return monthKey;
	return getMonthYearFormatter(getLocale()).format(new Date(Date.UTC(y, m - 1, 1)));
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

export function toDateTimeLocalValue(value?: Date | string | null): string {
	const date = value ? (value instanceof Date ? value : new Date(value)) : new Date();
	if (Number.isNaN(date.getTime())) return "";

	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
