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
import { withSyncDb } from "./utils/db.ts";
import { formatDuration, formatError } from "./utils/index.ts";
import { hasR2Config } from "./utils/r2.ts";

import "./utils/prelude.ts";

type CommandHandler = (inputArg?: string, outputArg?: string) => Promise<void>;

function createSharingCommands(channel: "misc" | "ost" | "upload"): Record<string, CommandHandler> {
	return {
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

const COMMANDS: Record<string, Record<string, CommandHandler>> = {
	collections: {
		transform: (inputArg, outputArg) => transform(inputArg, outputArg),
		fetch: (inputArg, outputArg) => fetchReleases(inputArg, outputArg),
		sync: (inputArg) => sync(inputArg),
	},
	missing: {
		transform: (inputArg, outputArg) => transformMissing(inputArg, outputArg),
		sync: (inputArg, outputArg) => syncMissing(inputArg, outputArg),
	},
	misc: createSharingCommands("misc"),
	ost: createSharingCommands("ost"),
	upload: createSharingCommands("upload"),
	"change-log": {
		transform: (inputArg, outputArg) => transformChangeLog(inputArg, outputArg),
		sync: (inputArg) => syncChangeLog(inputArg),
	},
};

async function runAll(): Promise<void> {
	const r2Configured = hasR2Config();
	const sharingChannels = ["misc", "ost", "upload"] as const;

	await withSyncDb(async (sharedDb) => {
		const steps: Array<{ label: string; run: () => Promise<void> }> = [
			{ label: "collections transform", run: () => transform() },
			{ label: "collections fetch", run: () => fetchReleases() },
			{ label: "collections sync", run: () => sync(undefined, sharedDb) },
			{ label: "missing transform", run: () => transformMissing() },
			{ label: "missing sync", run: () => syncMissing(undefined, undefined, sharedDb) },
			...sharingChannels.flatMap((ch) => [
				{ label: `${ch} transform`, run: () => transformSharing(ch) },
				...(r2Configured
					? [
							{
								label: `${ch} download-images`,
								run: async () => {
									await downloadSharingImages(ch);
								},
							},
							{ label: `${ch} upload-images`, run: () => uploadSharingImages(ch) },
						]
					: [
							{
								label: `${ch} images (skipped)`,
								run: async () => {
									console.log(
										`[all] Skipping ${ch} image download/upload (R2 env vars not configured).`,
									);
								},
							},
						]),
				{ label: `${ch} sync`, run: () => syncSharing(ch, undefined, sharedDb) },
			]),
			{ label: "change-log transform", run: () => transformChangeLog() },
			{ label: "change-log sync", run: () => syncChangeLog(undefined, sharedDb) },
		];

		for (const step of steps) {
			console.log(`\n=== [all] ${step.label} ===`);
			await step.run();
		}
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

	const group = subcommand ? COMMANDS[subcommand] : undefined;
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
	console.error("  node src/index.ts collections transform [inputPath] [outputPath]");
	console.error("  node src/index.ts collections fetch [inputPath] [outputPath]");
	console.error("  node src/index.ts collections sync [inputPath]");
	console.error("  node src/index.ts missing transform [inputPath] [outputPath]");
	console.error("  node src/index.ts missing sync [inputPath]");
	console.error("  node src/index.ts <misc|ost|upload> transform [inputPath] [outputPath]");
	console.error(
		"  node src/index.ts <misc|ost|upload> download-images [inputPath] [manifestPath]",
	);
	console.error("  node src/index.ts <misc|ost|upload> upload-images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> sync [inputPath]");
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
