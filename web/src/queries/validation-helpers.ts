import * as z from "zod/mini";

import type { InfoLink } from "db/schema";

import { extractUrlHost, isHttpUrl } from "@/utils/links";

export const positiveIdSchema = z.number().check(z.int(), z.gte(1));
export const positiveCoercedIdSchema = z.optional(z.coerce.number().check(z.int(), z.positive()));
export const idInputSchema = z.object({ id: positiveIdSchema });

export const nullableTrimmedStringSchema = z.optional(z.nullable(z.string().check(z.trim())));

export function httpUrlSchema(message: string) {
	return z.pipe(
		z.string().check(z.trim()),
		z.url(message).check(z.refine(isHttpUrl, "URL must start with http:// or https://")),
	);
}

export const infoLinkMutationInput = z.object({
	label: z.optional(z.string().check(z.trim())),
	url: httpUrlSchema("Enter a valid info URL"),
});

export function normalizeInfoLinks(links: Array<{ label?: string; url: string }>): InfoLink[] {
	return links.map((link) => ({
		label: link.label?.trim() || extractUrlHost(link.url) || link.url,
		url: link.url,
	}));
}

export function assertFormData(data: unknown): FormData {
	if (!(data instanceof FormData)) {
		throw new Error("Expected multipart FormData.");
	}
	return data;
}
