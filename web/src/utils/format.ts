import { getLocale, type Locale } from "@/paraglide/runtime";

const numberFormatCache = new Map<Locale, Intl.NumberFormat>();
const percentFormatCache = new Map<Locale, Intl.NumberFormat>();

function getNumberFormatter(locale: Locale): Intl.NumberFormat {
	let formatter = numberFormatCache.get(locale);
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale);
		numberFormatCache.set(locale, formatter);
	}
	return formatter;
}

function getPercentFormatter(locale: Locale): Intl.NumberFormat {
	let formatter = percentFormatCache.get(locale);
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale, {
			style: "percent",
			maximumFractionDigits: 1,
		});
		percentFormatCache.set(locale, formatter);
	}
	return formatter;
}

export function formatNumber(value: number): string {
	return getNumberFormatter(getLocale()).format(value);
}

export function formatPercent(value: number): string {
	return getPercentFormatter(getLocale()).format(value);
}
