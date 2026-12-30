export const THEMES = [
	{ value: "graphite", label: "Graphite" },
	{ value: "pitch-black", label: "Pitch Black" },
	{ value: "claude", label: "Claude Pro Max" },
	{ value: "sonokai", label: "Sonokai" },
] as const;

export type Theme = (typeof THEMES)[number]["value"];

export const THEME_STORAGE_KEY = "dcidxr:theme";
export const THEME_DEFAULT: Theme = "graphite";

export function isTheme(value: unknown): value is Theme {
	return THEMES.some((t) => t.value === value);
}

export function readStoredTheme(): Theme {
	try {
		const value = localStorage.getItem(THEME_STORAGE_KEY);
		return isTheme(value) ? value : THEME_DEFAULT;
	} catch {
		return THEME_DEFAULT;
	}
}

export function applyTheme(theme: Theme) {
	if (theme === THEME_DEFAULT) delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;

	try {
		if (theme === THEME_DEFAULT) localStorage.removeItem(THEME_STORAGE_KEY);
		else localStorage.setItem(THEME_STORAGE_KEY, theme);
	} catch {
		// Storage may be unavailable; theme still applies for this session.
	}
}

/** Inline script run before paint to avoid a flash of the wrong theme. */
export const THEME_INIT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(${JSON.stringify(THEMES.map((x) => x.value).filter((v) => v !== THEME_DEFAULT))}.indexOf(t)>-1)document.documentElement.dataset.theme=t}catch(e){}`;
