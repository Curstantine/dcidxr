import { waitUntil } from "cloudflare:workers";

import type { ChangeLogAction } from "@/types/change-log";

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

export function dispatchCircleCrawlWorkflow(context: {
	source: string;
	circleId: number;
	circleName: string;
}): void {
	const token = env.GITHUB_DISPATCH_TOKEN;
	const repo = env.GITHUB_REPO;
	if (!token || !repo) {
		if (import.meta.env.DEV) {
			console.debug(
				`[crawl-dispatch] Skipping GitHub workflow_dispatch for ${context.source} circle=${context.circleId}: GITHUB_DISPATCH_TOKEN or GITHUB_REPO is not configured.`,
			);
		}
		return;
	}

	const workflow = env.GITHUB_CRAWL_WORKFLOW ?? "crawl-collections.yml";
	const ref = env.GITHUB_CRAWL_REF ?? "master";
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
					`[crawl-dispatch] GitHub workflow_dispatch failed (${res.status}) for ${context.source} circle=${context.circleId} (${context.circleName}): ${body.slice(0, 300)}`,
				);
			}
		} catch (error) {
			console.error(
				`[crawl-dispatch] GitHub workflow_dispatch error for ${context.source} circle=${context.circleId} (${context.circleName}):`,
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
