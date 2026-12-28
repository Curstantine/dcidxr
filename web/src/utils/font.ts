export const FONTS = [
	{ value: "default", label: "IBM Plex Sans" },
	{ value: "opendyslexic", label: "OpenDyslexic" },
	{ value: "system", label: "System Sans" },
] as const;

export type FontPreference = (typeof FONTS)[number]["value"];

export const FONT_STORAGE_KEY = "dcidxr:font";
export const FONT_DEFAULT = "default";

export function isFontPreference(value: unknown): value is FontPreference {
	return FONTS.some((f) => f.value === value);
}

export function readStoredFont(): FontPreference {
	try {
		const value = localStorage.getItem(FONT_STORAGE_KEY);
		return isFontPreference(value) ? value : FONT_DEFAULT;
	} catch {
		return FONT_DEFAULT;
	}
}

export function applyFont(font: FontPreference) {
	if (font === FONT_DEFAULT) delete document.documentElement.dataset.font;
	else document.documentElement.dataset.font = font;

	try {
		if (font === FONT_DEFAULT) localStorage.removeItem(FONT_STORAGE_KEY);
		else localStorage.setItem(FONT_STORAGE_KEY, font);
	} catch {
		// Storage may be unavailable; font still applies for this session.
	}
}

/** Inline script run before paint to avoid a flash of the wrong font. */
export const FONT_INIT_SCRIPT = `try{var f=localStorage.getItem(${JSON.stringify(FONT_STORAGE_KEY)});if(${JSON.stringify(FONTS.map((x) => x.value).filter((v) => v !== FONT_DEFAULT))}.indexOf(f)>-1)document.documentElement.dataset.font=f}catch(e){}`;
