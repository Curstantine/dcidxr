import { syncChangeLog } from "./change-log/sync.ts";
import { transformChangeLog } from "./change-log/transform.ts";
import { fetchReleases } from "./collections/fetch.ts";
import { sync } from "./collections/sync.ts";
import { transform } from "./collections/transform.ts";
import { syncMissing } from "./missing/sync.ts";
import { transformMissing } from "./missing/transform.ts";
import { downloadSharingImages } from "./sharing/download-images.ts";
import { syncSharing } from "./sharing/sync.ts";
import { transformSharing } from "./sharing/transform.ts";
import { uploadSharingImages } from "./sharing/upload-images.ts";
import { type SyncDb, withSyncDb } from "./utils/db.ts";
import { formatDuration, formatError } from "./utils/index.ts";
import { hasR2Config } from "./utils/r2.ts";

import "./utils/prelude.ts";

type CommandHandler = (inputArg?: string, outputArg?: string) => Promise<void>;
type GroupName = "collections" | "missing" | "misc" | "ost" | "upload" | "change-log";
type PipelineStep = { label: string; run: () => Promise<void> };

const ALL_GROUPS: readonly GroupName[] = [
	"collections",
	"missing",
	"misc",
	"ost",
	"upload",
	"change-log",
];

function createSharingCommands(channel: "misc" | "ost" | "upload"): Record<string, CommandHandler> {
	return {
		all: () => runGroupAll(channel),
		transform: (inputArg, outputArg) => transformSharing(channel, inputArg, outputArg),
		"download-images": async (inputArg, outputArg) => {
			await downloadSharingImages(channel, inputArg, outputArg);
		},
		"upload-images": (inputArg, outputArg) => uploadSharingImages(channel, inputArg, outputArg),
		images: async (inputArg, outputArg) => {
			const manifestPath = await downloadSharingImages(channel, inputArg);
			await uploadSharingImages(channel, inputArg, outputArg, manifestPath);
		},
		sync: (inputArg) => syncSharing(channel, inputArg),
	};
}

const COMMANDS: Record<GroupName, Record<string, CommandHandler>> = {
	collections: {
		all: () => runGroupAll("collections"),
		transform: (inputArg, outputArg) => transform(inputArg, outputArg),
		fetch: (inputArg, outputArg) => fetchReleases(inputArg, outputArg),
		sync: (inputArg) => sync(inputArg),
	},
	missing: {
		all: () => runGroupAll("missing"),
		transform: (inputArg, outputArg) => transformMissing(inputArg, outputArg),
		sync: (inputArg, outputArg) => syncMissing(inputArg, outputArg),
	},
	misc: createSharingCommands("misc"),
	ost: createSharingCommands("ost"),
	upload: createSharingCommands("upload"),
	"change-log": {
		all: () => runGroupAll("change-log"),
		transform: (inputArg, outputArg) => transformChangeLog(inputArg, outputArg),
		sync: (inputArg) => syncChangeLog(inputArg),
	},
};

function createGroupSteps(
	group: GroupName,
	sharedDb: SyncDb,
	r2Configured: boolean,
	scope: string,
): PipelineStep[] {
	switch (group) {
		case "collections":
			return [
				{ label: "collections transform", run: () => transform() },
				{ label: "collections fetch", run: () => fetchReleases() },
				{ label: "collections sync", run: () => sync(undefined, sharedDb) },
			];
		case "missing":
			return [
				{ label: "missing transform", run: () => transformMissing() },
				{ label: "missing sync", run: () => syncMissing(undefined, undefined, sharedDb) },
			];
		case "misc":
		case "ost":
		case "upload":
			return [
				{ label: `${group} transform`, run: () => transformSharing(group) },
				...(r2Configured
					? [
							{
								label: `${group} download-images`,
								run: async () => {
									await downloadSharingImages(group);
								},
							},
							{
								label: `${group} upload-images`,
								run: () => uploadSharingImages(group),
							},
						]
					: [
							{
								label: `${group} images (skipped)`,
								run: async () => {
									console.log(
										`[${scope}] Skipping ${group} image download/upload (R2 env vars not configured).`,
									);
								},
							},
						]),
				{ label: `${group} sync`, run: () => syncSharing(group, undefined, sharedDb) },
			];
		case "change-log":
			return [
				{ label: "change-log transform", run: () => transformChangeLog() },
				{ label: "change-log sync", run: () => syncChangeLog(undefined, sharedDb) },
			];
	}
}

async function runSteps(scope: string, steps: PipelineStep[]): Promise<void> {
	for (const step of steps) {
		console.log(`\n=== [${scope}] ${step.label} ===`);
		await step.run();
	}
}

async function runGroupAll(group: GroupName): Promise<void> {
	const r2Configured = hasR2Config();
	await withSyncDb(async (sharedDb) => {
		const steps = createGroupSteps(group, sharedDb, r2Configured, group);
		await runSteps(group, steps);
	});
}

async function runAll(): Promise<void> {
	const r2Configured = hasR2Config();
	await withSyncDb(async (sharedDb) => {
		const steps = ALL_GROUPS.flatMap((group) =>
			createGroupSteps(group, sharedDb, r2Configured, "all"),
		);
		await runSteps("all", steps);
	});
}

function isHelpFlag(value: string | undefined): boolean {
	return value === "help" || value === "--help" || value === "-h";
}

async function main(): Promise<void> {
	const stamp = performance.now();

	const args = process.argv.slice(2).filter((arg) => arg !== "--");
	const [subcommand, action, inputArg, outputArg] = args;

	if (isHelpFlag(subcommand)) {
		printUsage();
		return;
	}

	if (subcommand === "all") {
		if (isHelpFlag(action)) {
			printUsage();
			return;
		}
		await runAll();
		const elapsed = performance.now() - stamp;
		console.log("Command completed in", formatDuration(elapsed));
		return;
	}

	const group =
		subcommand && subcommand in COMMANDS ? COMMANDS[subcommand as GroupName] : undefined;
	if (!group) {
		printUsage();
		process.exitCode = 1;
		return;
	}

	if (isHelpFlag(action)) {
		printUsage();
		return;
	}

	const handler = action ? group[action] : undefined;
	if (!handler) {
		printUsage();
		process.exitCode = 1;
		return;
	}

	await handler(inputArg, outputArg);

	const elapsed = performance.now() - stamp;
	console.log("Command completed in", formatDuration(elapsed));
}

function printUsage(): void {
	console.error("Usage:");
	console.error("  node src/index.ts all");
	console.error("  node src/index.ts collections all");
	console.error("  node src/index.ts collections transform [inputPath] [outputPath]");
	console.error("  node src/index.ts collections fetch [inputPath] [outputPath]");
	console.error("  node src/index.ts collections sync [inputPath]");
	console.error("  node src/index.ts missing all");
	console.error("  node src/index.ts missing transform [inputPath] [outputPath]");
	console.error("  node src/index.ts missing sync [inputPath]");
	console.error("  node src/index.ts <misc|ost|upload> all");
	console.error("  node src/index.ts <misc|ost|upload> transform [inputPath] [outputPath]");
	console.error(
		"  node src/index.ts <misc|ost|upload> download-images [inputPath] [manifestPath]",
	);
	console.error("  node src/index.ts <misc|ost|upload> upload-images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> sync [inputPath]");
	console.error("  node src/index.ts change-log all");
	console.error("  node src/index.ts change-log transform [inputPath] [outputPath]");
	console.error("  node src/index.ts change-log sync [inputPath]");
	console.error("");
	console.error("Defaults:");
	console.error(
		"  collections transform: input=dist/collections/input.json output=dist/collections/transformed.json",
	);
	console.error(
		"  collections fetch:     input=dist/collections/transformed.json output=dist/collections/releases.json",
	);
	console.error("  collections sync:      input=dist/collections/releases.json");
	console.error(
		"  missing transform:     input=dist/missing/input.json output=dist/missing/transformed.json",
	);
	console.error("  missing sync:          input=dist/missing/transformed.json");
	console.error(
		"  <channel> transform:       input=dist/<channel>/input.json output=dist/<channel>/transformed.json",
	);
	console.error(
		"  <channel> download-images: input=dist/<channel>/transformed.json manifest=dist/<channel>/images-manifest.json",
	);
	console.error(
		"  <channel> upload-images:   input=dist/<channel>/transformed.json output=dist/<channel>/images.json",
	);
	console.error("  <channel> sync:            input=dist/<channel>/transformed.json");
	console.error(
		"  change-log transform:  input=dist/change-log/input.json output=dist/change-log/transformed.json",
	);
	console.error("  change-log sync:       input=dist/change-log/transformed.json");
}

try {
	await main();
} catch (error: unknown) {
	console.error(`Error: ${formatError(error)}`);
	process.exitCode = 1;
}
