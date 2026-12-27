import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader, setResponseStatus } from "@tanstack/react-start/server";
import { waitUntil } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";

import { canAccessCollections } from "@/auth/roles";

import { statsCache } from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import type { StatsOverview } from "@/types/stats";

import { computeStatsOverview } from "./stats-compute";

import { db, runWithRequestContext } from "@/db";

const STATS_CACHE_KEY = "overview:v1";
const EDGE_CACHE_URL = "https://stats-cache.internal/overview/v1";

const MEMORY_TTL_MS = 10 * 60_000; // 10 minutes
const EDGE_TTL_SECONDS = 30 * 60; // 30 minutes
const DB_SOFT_TTL_MS = 6 * 60 * 60_000; // 6 hours
const DB_HARD_TTL_MS = 24 * 60 * 60_000; // 24 hours
const ADMIN_REFRESH_COOLDOWN_MS = 60_000; // 1 minute

type MemoryCacheEntry = {
	data: StatsOverview;
	expiresAt: number;
};

let memoryCache: MemoryCacheEntry | null = null;
let inflightLoad: Promise<StatsOverview> | null = null;

function setPrivateCacheHeaders() {
	setResponseHeader("Cache-Control", "private, max-age=300, stale-while-revalidate=3600");
}

function getEdgeCache(): Cache | null {
	try {
		if (typeof caches !== "undefined" && "default" in caches) {
			return (caches as unknown as { default: Cache }).default;
		}
	} catch {
		// Edge cache unavailable in local/node environments.
	}
	return null;
}

function isValidStatsOverview(value: unknown): value is StatsOverview {
	return (
		typeof value === "object" &&
		value !== null &&
		"version" in value &&
		(value as { version?: unknown }).version === 1 &&
		"computedAt" in value &&
		typeof (value as { computedAt?: unknown }).computedAt === "string"
	);
}

function scheduleBackground(task: () => Promise<void>) {
	const wrapped = task().catch((error) => {
		console.error("[stats] background task failed:", error);
	});
	try {
		waitUntil(wrapped);
	} catch {
		// waitUntil unavailable outside Workers runtime.
	}
}

async function readEdgeCache(): Promise<StatsOverview | null> {
	const cache = getEdgeCache();
	if (!cache) return null;
	try {
		const res = await cache.match(EDGE_CACHE_URL);
		if (!res) return null;
		const parsed: unknown = await res.json();
		return isValidStatsOverview(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

async function writeEdgeCache(data: StatsOverview): Promise<void> {
	const cache = getEdgeCache();
	if (!cache) return;
	try {
		const res = new Response(JSON.stringify(data), {
			headers: {
				"Content-Type": "application/json",
				"Cache-Control": `public, max-age=${EDGE_TTL_SECONDS}`,
			},
		});
		await cache.put(EDGE_CACHE_URL, res);
	} catch {
		// Ignore cache write failures.
	}
}

function setMemoryCache(data: StatsOverview) {
	memoryCache = {
		data,
		expiresAt: Date.now() + MEMORY_TTL_MS,
	};
}

async function upsertStatsSnapshot(data: StatsOverview): Promise<void> {
	await db
		.insert(statsCache)
		.values({
			key: STATS_CACHE_KEY,
			payload: data as unknown as Record<string, unknown>,
			computedAt: new Date(data.computedAt),
			refreshingUntil: null,
		})
		.onConflictDoUpdate({
			target: statsCache.key,
			set: {
				payload: data as unknown as Record<string, unknown>,
				computedAt: new Date(data.computedAt),
				refreshingUntil: null,
			},
		});
}

async function tryAcquireRefreshLease(): Promise<boolean> {
	const res = await db.execute<{ key: string }>(sql`
		UPDATE stats_cache
		SET refreshing_until = NOW() + INTERVAL '2 minutes'
		WHERE key = ${STATS_CACHE_KEY}
			AND (refreshing_until IS NULL OR refreshing_until < NOW())
		RETURNING key
	`);
	return res.rows.length > 0;
}

async function releaseRefreshLease(): Promise<void> {
	await db
		.update(statsCache)
		.set({ refreshingUntil: null })
		.where(eq(statsCache.key, STATS_CACHE_KEY))
		.catch(() => {});
}

async function recomputeAndStore(): Promise<StatsOverview> {
	const data = await computeStatsOverview();
	await upsertStatsSnapshot(data);
	setMemoryCache(data);
	scheduleBackground(() => writeEdgeCache(data));
	return data;
}

async function refreshInBackgroundWithLease(): Promise<void> {
	await runWithRequestContext(async () => {
		const acquired = await tryAcquireRefreshLease();
		if (!acquired) return;
		try {
			await recomputeAndStore();
		} catch (error) {
			await releaseRefreshLease();
			throw error;
		}
	});
}

async function loadStatsOverview(): Promise<StatsOverview> {
	const now = Date.now();

	// Tier 2: Worker isolate memory
	if (memoryCache && memoryCache.expiresAt > now) {
		return memoryCache.data;
	}

	// Tier 3: Cloudflare Edge Cache
	const edgeHit = await readEdgeCache();
	if (edgeHit) {
		setMemoryCache(edgeHit);
		return edgeHit;
	}

	// Tier 4: PostgreSQL stats_cache snapshot table (O(1) PK lookup)
	const [row] = await db
		.select({
			payload: statsCache.payload,
			computedAt: statsCache.computedAt,
		})
		.from(statsCache)
		.where(eq(statsCache.key, STATS_CACHE_KEY))
		.limit(1);

	if (row && isValidStatsOverview(row.payload)) {
		const data = row.payload;
		const ageMs = now - row.computedAt.getTime();

		if (ageMs < DB_SOFT_TTL_MS) {
			setMemoryCache(data);
			scheduleBackground(() => writeEdgeCache(data));
			return data;
		}

		if (ageMs < DB_HARD_TTL_MS) {
			setMemoryCache(data);
			scheduleBackground(() => writeEdgeCache(data));
			scheduleBackground(() => refreshInBackgroundWithLease());
			return data;
		}
	}

	// Missing or hard-expired: recompute synchronously and persist.
	return await recomputeAndStore();
}

function redactCollectionsStats(data: StatsOverview): StatsOverview {
	return {
		...data,
		summary: {
			...data.summary,
			totalCircles: 0,
			totalCollectionReleases: 0,
			totalCollectionTracks: 0,
			totalMissingDiscographies: 0,
			totalMissingReleases: 0,
			totalChangeLogs: 0,
		},
		collections: {
			byStatus: {
				complete: 0,
				incomplete: 0,
				missing: 0,
			},
			avgReleasesPerCircle: 0,
			avgTracksPerRelease: 0,
			topCircles: [],
		},
		missingByFormat: {
			any: 0,
			lossless: 0,
			log100: 0,
			other: 0,
		},
		changelog: {
			byAction: {
				added: 0,
				updated: 0,
				retagged: 0,
				changed: 0,
				removed: 0,
				other: 0,
			},
			monthlyTrend: [],
		},
	};
}

export const fetchStatsOverview = createServerFn({ method: "GET" })
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context }): Promise<StatsOverview> => {
		setPrivateCacheHeaders();

		let overview: StatsOverview;
		if (memoryCache && memoryCache.expiresAt > Date.now()) {
			overview = memoryCache.data;
		} else {
			if (!inflightLoad) {
				inflightLoad = loadStatsOverview().finally(() => {
					inflightLoad = null;
				});
			}

			overview = await inflightLoad;
		}

		return canAccessCollections(context.auth.session.user.role)
			? overview
			: redactCollectionsStats(overview);
	});

export const refreshStatsOverview = createServerFn({ method: "POST" })
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async (): Promise<StatsOverview> => {
		const [existing] = await db
			.select({ computedAt: statsCache.computedAt })
			.from(statsCache)
			.where(eq(statsCache.key, STATS_CACHE_KEY))
			.limit(1);

		if (existing) {
			const elapsedMs = Date.now() - existing.computedAt.getTime();
			if (elapsedMs < ADMIN_REFRESH_COOLDOWN_MS) {
				const retrySeconds = Math.ceil((ADMIN_REFRESH_COOLDOWN_MS - elapsedMs) / 1000);
				setResponseStatus(429);
				throw new Error(`Stats were refreshed recently. Try again in ${retrySeconds}s.`);
			}
		}

		const data = await computeStatsOverview();
		await upsertStatsSnapshot(data);
		setMemoryCache(data);
		await writeEdgeCache(data);
		setPrivateCacheHeaders();
		return data;
	});

export const statsOverviewQueryOptions = () =>
	queryOptions({
		queryKey: ["stats", "overview"],
		queryFn: () => fetchStatsOverview(),
		staleTime: 15 * 60_000,
		gcTime: 60 * 60_000,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		refetchInterval: false,
	});
