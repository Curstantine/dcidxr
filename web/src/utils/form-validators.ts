import { isHttpUrl } from "@/utils/links";

export function splitLines(value: string): string[] {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function validateHttpUrl(value: string, requiredMessage?: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed.length === 0) return requiredMessage;
	try {
		new URL(trimmed);
	} catch {
		return "Enter a valid URL";
	}
	if (!isHttpUrl(trimmed)) {
		return "URL must start with http:// or https://";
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
