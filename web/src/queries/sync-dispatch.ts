import { waitUntil } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import { pendingSync, type syncEntityTypeEnum } from "db/schema";

import type { ChangeLogAction } from "@/types/change-log";

import { db } from "@/db";
import { env } from "@/env";

const CRAWL_TRIGGERING_ACTIONS: ReadonlySet<ChangeLogAction> = new Set([
	"added",
	"removed",
	"retagged",
	"changed",
	"updated",
]);

export function shouldTriggerCircleCrawl(action: ChangeLogAction): boolean {
	return CRAWL_TRIGGERING_ACTIONS.has(action);
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbExecutor = typeof db | DbTx;

export type SyncEntityType = (typeof syncEntityTypeEnum.enumValues)[number];

export type PendingSyncTarget = {
	entityType: SyncEntityType;
	entityId: number;
};

export async function enqueuePendingSync(
	executor: DbExecutor,
	targets: PendingSyncTarget[],
	requestedAt: Date = new Date(),
): Promise<void> {
	if (targets.length === 0) return;

	const deduped = new Map<string, PendingSyncTarget>();
	for (const target of targets) {
		deduped.set(`${target.entityType}:${target.entityId}`, target);
	}
	const uniqueTargets = Array.from(deduped.values());

	await executor
		.insert(pendingSync)
		.values(uniqueTargets.map((t) => ({ ...t, requestedAt })))
		.onConflictDoUpdate({
			target: [pendingSync.entityType, pendingSync.entityId],
			set: { requestedAt },
		});
}

export async function deletePendingSync(
	executor: DbExecutor,
	target: PendingSyncTarget,
): Promise<void> {
	await executor
		.delete(pendingSync)
		.where(
			and(
				eq(pendingSync.entityType, target.entityType),
				eq(pendingSync.entityId, target.entityId),
			),
		);
}

export function dispatchPendingSyncWorkflow(context: {
	source: string;
	entityType: SyncEntityType;
	entityId: number;
	label?: string;
}): void {
	const token = env.GITHUB_DISPATCH_TOKEN;
	const repo = env.GITHUB_REPO;
	const logTarget = `${context.source} ${context.entityType}=${context.entityId}${context.label ? ` (${context.label})` : ""}`;

	if (!token || !repo) {
		if (import.meta.env.DEV) {
			console.debug(
				`[sync-dispatch] Skipping GitHub workflow_dispatch for ${logTarget}: GITHUB_DISPATCH_TOKEN or GITHUB_REPO is not configured.`,
			);
		}
		return;
	}

	const workflow = env.GITHUB_SYNC_WORKFLOW ?? "sync-pending.yml";
	const ref = env.GITHUB_SYNC_REF ?? "master";
	const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;

	const task = (async () => {
		try {
			const res = await fetch(url, {
				method: "POST",
				headers: {
					Accept: "application/vnd.github+json",
					Authorization: `Bearer ${token}`,
					"X-GitHub-Api-Version": "2022-11-28",
					"User-Agent": "dcidxr-web",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ ref }),
				signal: AbortSignal.timeout(8_000),
			});
			if (!res.ok) {
				const body = await res.text().catch(() => "");
				console.error(
					`[sync-dispatch] GitHub workflow_dispatch failed (${res.status}) for ${logTarget}: ${body.slice(0, 300)}`,
				);
			}
		} catch (error) {
			console.error(
				`[sync-dispatch] GitHub workflow_dispatch error for ${logTarget}:`,
				error,
			);
		}
	})();

	try {
		waitUntil(task);
	} catch {
		void task;
	}
}
