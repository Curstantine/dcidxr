import * as z from "zod/mini";

export function isHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export const positiveIdSchema = z.number().check(z.int(), z.gte(1));

export const nullableTrimmedStringSchema = z.optional(z.nullable(z.string().check(z.trim())));

export function httpUrlSchema(message: string) {
	return z.pipe(
		z.string().check(z.trim()),
		z.url(message).check(z.refine(isHttpUrl, "URL must start with http:// or https://")),
	);
}
