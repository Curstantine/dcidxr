import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import * as z from "zod/mini";

import { canAccessCollections } from "@/auth/roles";

import { serverMeta } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import {
	SERVER_META_KEYS,
	type ServerMetaKey,
	type StatusAnnouncement,
	type StatusAnnouncementSeverity,
} from "@/types/meta";
import type { ShareChannel } from "@/types/sharing";

import { db } from "@/db";

export const COLLECTIONS_META_KEYS = ["last_crawled", "last_indexed"] as const;
export const MISSING_META_KEYS = ["last_missing_indexed"] as const;
export const CHANGELOG_META_KEYS = ["last_change_log_indexed"] as const;

const RESTRICTED_META_KEYS = new Set<string>([
	...COLLECTIONS_META_KEYS,
	...MISSING_META_KEYS,
	...CHANGELOG_META_KEYS,
]);

export const META_KEY_BY_CHANNEL: Record<ShareChannel, readonly ServerMetaKey[]> = {
	misc: ["last_misc_indexed", "last_misc_links_checked"],
	ost: ["last_ost_indexed", "last_ost_links_checked"],
	upload: ["last_upload_indexed", "last_upload_links_checked"],
};

const fetchServerMetaInput = z.object({
	keys: z.array(z.enum(SERVER_META_KEYS)),
});

export const fetchServerMeta = createServerFn({ method: "GET" })
	.validator(fetchServerMetaInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { keys } }) => {
		const allowedKeys = canAccessCollections(context.auth.session.user.role)
			? keys
			: keys.filter((key) => !RESTRICTED_META_KEYS.has(key));
		if (allowedKeys.length === 0) return [];
		return await db.query.serverMeta.findMany({
			where: { key: { in: allowedKeys } },
		});
	});

export const serverMetaQueryOptions = (keys: readonly ServerMetaKey[]) =>
	queryOptions({
		queryKey: ["serverMeta", ...keys],
		queryFn: () => fetchServerMeta({ data: { keys: [...keys] } }),
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: false,
		refetchInterval: false,
	});

const statusAnnouncementSeveritySchema = z.enum(["info", "warning", "outage"]);

const storedStatusAnnouncementSchema = z.object({
	message: z.string().check(z.trim(), z.minLength(1)),
	severity: statusAnnouncementSeveritySchema,
});

export const setStatusAnnouncementInput = z.object({
	message: z.string().check(z.trim(), z.maxLength(500)),
	severity: statusAnnouncementSeveritySchema,
});

function parseStatusAnnouncement(raw: string | undefined): StatusAnnouncement | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;

	try {
		const parsed = storedStatusAnnouncementSchema.safeParse(JSON.parse(trimmed));
		if (parsed.success) {
			return parsed.data;
		}
	} catch {
		// Fall back to plain-text announcement if edited directly in DB.
	}

	return {
		message: trimmed,
		severity: "info" satisfies StatusAnnouncementSeverity,
	};
}

export const fetchStatusAnnouncement = createServerFn({ method: "GET" })
	.middleware([loggingMiddleware])
	.handler(async (): Promise<StatusAnnouncement | null> => {
		const row = await db.query.serverMeta.findFirst({
			where: { key: "status_announcement" },
		});
		return parseStatusAnnouncement(row?.value);
	});

export const statusAnnouncementQueryOptions = () =>
	queryOptions({
		queryKey: ["statusAnnouncement"],
		queryFn: () => fetchStatusAnnouncement(),
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: false,
		refetchInterval: false,
	});

export const setStatusAnnouncement = createServerFn({ method: "POST" })
	.validator(setStatusAnnouncementInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ data: { message, severity } }): Promise<StatusAnnouncement | null> => {
		if (!message) {
			await db.delete(serverMeta).where(eq(serverMeta.key, "status_announcement"));
			return null;
		}

		const payload: StatusAnnouncement = { message, severity };
		const value = JSON.stringify(payload);

		await db
			.insert(serverMeta)
			.values({ key: "status_announcement", value })
			.onConflictDoUpdate({ target: serverMeta.key, set: { value } });

		return payload;
	});
