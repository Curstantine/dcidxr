import { type Locale, locales } from "@/paraglide/runtime";

export const LOCALE_LABELS: Record<Locale, string> = {
	en: "English",
	id: "Bahasa Indonesia",
	ja: "日本語",
	"zh-CN": "简体中文",
	ru: "Русский",
};

export const LOCALE_ITEMS: readonly { readonly value: Locale; readonly label: string }[] =
	locales.map((value) => ({
		value,
		label: LOCALE_LABELS[value],
	}));

export function isLocaleValue(value: unknown): value is Locale {
	return typeof value === "string" && (locales as readonly string[]).includes(value);
}
