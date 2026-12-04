import * as z from "zod/mini";

const httpUrlSchema = z.url();

export function splitLines(value: string): string[] {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function validateHttpUrl(value: string, requiredMessage?: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed.length === 0) return requiredMessage;
	if (!httpUrlSchema.safeParse(trimmed).success) return "Enter a valid URL";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return "URL must start with http:// or https://";
		}
	} catch {
		return "Enter a valid URL";
	}
	return undefined;
}

export function validateNonNegativeInt(value: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed.length > 0 && !/^\d+$/.test(trimmed)) {
		return "Must be >= 0";
	}
	return undefined;
}
