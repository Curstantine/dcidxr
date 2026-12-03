import { syncChangeLog } from "./change-log/sync.ts";
import { transformChangeLog } from "./change-log/transform.ts";
import { fetchReleases } from "./collections/fetch.ts";
import { start } from "./collections/start.ts";
import { sync } from "./collections/sync.ts";
import { transform } from "./collections/transform.ts";
import { syncMissing } from "./missing/sync.ts";
import { transformMissing } from "./missing/transform.ts";
import { syncSharing } from "./sharing/sync.ts";
import { transformSharing } from "./sharing/transform.ts";
import { formatDuration, formatError } from "./utils/index.ts";

import "./utils/prelude.ts";

type CommandHandler = (inputArg?: string, outputArg?: string) => Promise<void>;

const COMMANDS: Record<string, Record<string, CommandHandler>> = {
	collections: {
		start: () => start(),
		transform: (inputArg, outputArg) => transform(inputArg, outputArg),
		fetch: (inputArg, outputArg) => fetchReleases(inputArg, outputArg),
		sync: (inputArg) => sync(inputArg),
	},
	missing: {
		transform: (inputArg, outputArg) => transformMissing(inputArg, outputArg),
		sync: (inputArg) => syncMissing(inputArg),
	},
	misc: {
		transform: (inputArg, outputArg) => transformSharing("misc", inputArg, outputArg),
		sync: (inputArg) => syncSharing("misc", inputArg),
	},
	ost: {
		transform: (inputArg, outputArg) => transformSharing("ost", inputArg, outputArg),
		sync: (inputArg) => syncSharing("ost", inputArg),
	},
	upload: {
		transform: (inputArg, outputArg) => transformSharing("upload", inputArg, outputArg),
		sync: (inputArg) => syncSharing("upload", inputArg),
	},
	"change-log": {
		transform: (inputArg, outputArg) => transformChangeLog(inputArg, outputArg),
		sync: (inputArg) => syncChangeLog(inputArg),
	},
};

async function runAll(): Promise<void> {
	const steps: Array<{ label: string; run: () => Promise<void> }> = [
		{ label: "collections transform", run: () => transform() },
		{ label: "collections fetch", run: () => fetchReleases() },
		{ label: "collections sync", run: () => sync() },
		{ label: "missing transform", run: () => transformMissing() },
		{ label: "missing sync", run: () => syncMissing() },
		{ label: "misc transform", run: () => transformSharing("misc") },
		{ label: "misc sync", run: () => syncSharing("misc") },
		{ label: "ost transform", run: () => transformSharing("ost") },
		{ label: "ost sync", run: () => syncSharing("ost") },
		{ label: "upload transform", run: () => transformSharing("upload") },
		{ label: "upload sync", run: () => syncSharing("upload") },
		{ label: "change-log transform", run: () => transformChangeLog() },
		{ label: "change-log sync", run: () => syncChangeLog() },
	];

	for (const step of steps) {
		console.log(`\n=== [all] ${step.label} ===`);
		await step.run();
	}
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
	console.error("  node src/index.ts collections start");
	console.error("  node src/index.ts collections transform [inputPath] [outputPath]");
	console.error("  node src/index.ts collections fetch [inputPath] [outputPath]");
	console.error("  node src/index.ts collections sync [inputPath]");
	console.error("  node src/index.ts missing transform [inputPath] [outputPath]");
	console.error("  node src/index.ts missing sync [inputPath]");
	console.error("  node src/index.ts <misc|ost|upload> transform [inputPath] [outputPath]");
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
		"  <channel> transform:   input=dist/<channel>/input.json output=dist/<channel>/transformed.json",
	);
	console.error("  <channel> sync:        input=dist/<channel>/transformed.json");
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
