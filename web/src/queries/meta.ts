import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import * as z from "zod/mini";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { db } from "@/db";

export const fetchServerMeta = createServerFn({ method: "GET" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async () => {
		return await db.query.serverMeta.findMany({
			where: { key: { OR: ["last_crawled", "last_indexed"] } },
		});
	});

export const fetchMissingMeta = createServerFn({ method: "GET" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async () => {
		return await db.query.serverMeta.findMany({
			where: { key: "last_missing_indexed" },
		});
	});

export const fetchChannelMetaInput = z.object({
	key: z.enum([
		"last_misc_indexed",
		"last_ost_indexed",
		"last_upload_indexed",
		"last_change_log_indexed",
	]),
});

export const fetchChannelMeta = createServerFn({ method: "GET" })
	.validator(fetchChannelMetaInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ data: { key } }) => {
		return await db.query.serverMeta.findMany({
			where: { key },
		});
	});

export type FetchServerMetaShape = Awaited<ReturnType<typeof fetchServerMeta>>;

export const serverMetaQueryOptions = queryOptions({
	queryKey: ["serverMeta"],
	queryFn: fetchServerMeta,
	refetchOnWindowFocus: false,
	refetchInterval: false,
});

export const missingMetaQueryOptions = queryOptions({
	queryKey: ["serverMeta", "missing"],
	queryFn: fetchMissingMeta,
	refetchOnWindowFocus: false,
	refetchInterval: false,
});

export type ChannelMetaKey = z.infer<typeof fetchChannelMetaInput>["key"];

export const channelMetaQueryOptions = (key: ChannelMetaKey) =>
	queryOptions({
		queryKey: ["serverMeta", key],
		queryFn: () => fetchChannelMeta({ data: { key } }),
		refetchOnWindowFocus: false,
		refetchInterval: false,
	});
