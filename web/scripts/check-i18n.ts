import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, "..");
const SETTINGS_PATH = path.join(WEB_DIR, "project.inlang", "settings.json");
const MESSAGES_DIR = path.join(WEB_DIR, "messages");
const LOCALE_UTILS_PATH = path.join(WEB_DIR, "src", "utils", "locale.ts");

type InlangSettings = {
	baseLocale: string;
	locales: string[];
};

type MessageEntry = string | Array<{ match?: Record<string, string> }>;
type MessageCatalog = Record<string, MessageEntry>;

function extractPlaceholders(entry: MessageEntry): Set<string> {
	const texts: string[] = [];
	if (typeof entry === "string") {
		texts.push(entry);
	} else if (Array.isArray(entry)) {
		for (const variant of entry) {
			if (variant?.match && typeof variant.match === "object") {
				for (const val of Object.values(variant.match)) {
					if (typeof val === "string") texts.push(val);
				}
			}
		}
	}
	const placeholders = new Set<string>();
	for (const text of texts) {
		for (const match of text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
			if (match[1]) placeholders.add(match[1]);
		}
	}
	return placeholders;
}

function main() {
	if (!existsSync(SETTINGS_PATH)) {
		console.error(`Missing ${SETTINGS_PATH}`);
		process.exit(1);
	}

	const settings = JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as InlangSettings;
	const { baseLocale, locales } = settings;

	if (!baseLocale || !Array.isArray(locales) || locales.length === 0) {
		console.error("Invalid project.inlang/settings.json: baseLocale and locales are required.");
		process.exit(1);
	}

	const basePath = path.join(MESSAGES_DIR, `${baseLocale}.json`);
	if (!existsSync(basePath)) {
		console.error(`Missing base locale catalog: ${basePath}`);
		process.exit(1);
	}

	const baseCatalog = JSON.parse(readFileSync(basePath, "utf8")) as MessageCatalog;
	const baseKeys = Object.keys(baseCatalog).filter((k) => k !== "$schema");
	const baseKeySet = new Set(baseKeys);

	let hasError = false;

	if (existsSync(LOCALE_UTILS_PATH)) {
		const localeUtilsSource = readFileSync(LOCALE_UTILS_PATH, "utf8");
		for (const locale of locales) {
			const quoted = `"${locale}"`;
			const bare = new RegExp(`\\b${locale}:`);
			if (!localeUtilsSource.includes(quoted) && !bare.test(localeUtilsSource)) {
				console.error(
					`[i18n] Locale "${locale}" is missing from LOCALE_LABELS in src/utils/locale.ts`,
				);
				hasError = true;
			}
		}
	}

	for (const locale of locales) {
		const filePath = path.join(MESSAGES_DIR, `${locale}.json`);
		if (!existsSync(filePath)) {
			console.error(`[i18n] Missing message file for locale "${locale}": ${filePath}`);
			hasError = true;
			continue;
		}

		let catalog: MessageCatalog;
		try {
			catalog = JSON.parse(readFileSync(filePath, "utf8")) as MessageCatalog;
		} catch (err) {
			console.error(`[i18n] Invalid JSON in ${filePath}:`, err);
			hasError = true;
			continue;
		}

		if (locale === baseLocale) continue;

		const localeKeys = Object.keys(catalog).filter((k) => k !== "$schema");
		const localeKeySet = new Set(localeKeys);

		const missing = baseKeys.filter((k) => !localeKeySet.has(k));
		const extra = localeKeys.filter((k) => !baseKeySet.has(k));

		if (missing.length > 0) {
			console.error(`[i18n] Locale "${locale}" is missing ${missing.length} key(s):`);
			for (const key of missing.slice(0, 20)) {
				console.error(`  - ${key}`);
			}
			if (missing.length > 20) {
				console.error(`  ... and ${missing.length - 20} more`);
			}
			hasError = true;
		}

		if (extra.length > 0) {
			console.error(`[i18n] Locale "${locale}" has ${extra.length} extra key(s):`);
			for (const key of extra.slice(0, 20)) {
				console.error(`  + ${key}`);
			}
			if (extra.length > 20) {
				console.error(`  ... and ${extra.length - 20} more`);
			}
			hasError = true;
		}

		for (const key of baseKeys) {
			if (!localeKeySet.has(key)) continue;
			const expected = extractPlaceholders(baseCatalog[key]);
			const actual = extractPlaceholders(catalog[key]);

			const missingPlaceholders = [...expected].filter((p) => !actual.has(p));
			const extraPlaceholders = [...actual].filter((p) => !expected.has(p));

			if (missingPlaceholders.length > 0 || extraPlaceholders.length > 0) {
				console.error(
					`[i18n] Placeholder mismatch in "${locale}.${key}": expected {${[...expected].join(", ")}}, got {${[...actual].join(", ")}}`,
				);
				hasError = true;
			}
		}
	}

	if (hasError) {
		process.exit(1);
	}

	console.log(
		`[i18n] OK: ${locales.length} locales (${locales.join(", ")}), ${baseKeys.length} keys verified.`,
	);
}

main();
