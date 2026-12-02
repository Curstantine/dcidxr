import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import * as z from "zod/mini";

import { serverMetaKeyEnum } from "db/schema";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { ServerMetaKey } from "@/types/meta";
import type { ShareChannel } from "@/types/sharing";

import { db } from "@/db";

export const COLLECTIONS_META_KEYS = ["last_crawled", "last_indexed"] as const;
export const MISSING_META_KEYS = ["last_missing_indexed"] as const;
export const CHANGELOG_META_KEYS = ["last_change_log_indexed"] as const;

export const META_KEY_BY_CHANNEL: Record<ShareChannel, readonly [ServerMetaKey]> = {
	misc: ["last_misc_indexed"],
	ost: ["last_ost_indexed"],
	upload: ["last_upload_indexed"],
};

export const fetchServerMetaInput = z.object({
	keys: z.array(z.enum(serverMetaKeyEnum.enumValues)),
});

export const fetchServerMeta = createServerFn({ method: "GET" })
	.validator(fetchServerMetaInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ data: { keys } }) => {
		if (keys.length === 0) return [];
		return await db.query.serverMeta.findMany({
			where: { key: { in: keys } },
		});
	});

export type FetchServerMetaShape = Awaited<ReturnType<typeof fetchServerMeta>>;

export const serverMetaQueryOptions = (keys: readonly ServerMetaKey[]) =>
	queryOptions({
		queryKey: ["serverMeta", ...keys],
		queryFn: () => fetchServerMeta({ data: { keys: [...keys] } }),
		refetchOnWindowFocus: false,
		refetchInterval: false,
	});
