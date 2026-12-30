import { m } from "@/paraglide/messages";

export function splitLines(value: string): string[] {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function validateHttpUrl(value: string, requiredMessage?: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed.length === 0) return requiredMessage;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return m.validation_valid_url();
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return m.validation_http_url();
	}
	return undefined;
}

export function validateNonNegativeInt(value: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed.length > 0 && !/^\d+$/.test(trimmed)) {
		return m.validation_non_negative_int();
	}
	return undefined;
}
