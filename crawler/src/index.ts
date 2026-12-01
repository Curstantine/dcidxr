import { fetchReleases } from "./fetch.ts";
import { start } from "./start.ts";
import { syncMissing } from "./sync-missing.ts";
import { sync } from "./sync.ts";
import { transformMissing } from "./transform-missing.ts";
import { transform } from "./transform.ts";
import { formatDuration } from "./utils/index.ts";

import "./utils/prelude.ts";

async function main(): Promise<void> {
	const stamp = performance.now();

	const args = process.argv.slice(2);
	const normalizedArgs = args[1] === "--" ? [args[0], ...args.slice(2)] : args;
	const [command, inputArg, outputArg] = normalizedArgs;

	switch (command) {
		case "start":
			await start();
			break;
		case "transform":
			await transform(inputArg, outputArg);
			break;
		case "fetch":
			await fetchReleases(inputArg, outputArg);
			break;
		case "sync":
			await sync(inputArg);
			break;
		case "transform-missing":
			await transformMissing(inputArg, outputArg);
			break;
		case "sync-missing":
			await syncMissing(inputArg);
			break;
		case "help":
		case "--help":
		case "-h":
			printUsage();
			break;
		default:
			printUsage();
			process.exitCode = 1;
			return;
	}

	const elapsed = performance.now() - stamp;
	console.log("Command completed in", formatDuration(elapsed));
}

function printUsage(): void {
	console.error("Usage:");
	console.error("  node src/index.ts start");
	console.error("  node src/index.ts transform [inputPath] [outputPath]");
	console.error("  node src/index.ts fetch [inputPath] [outputPath]");
	console.error("  node src/index.ts sync [inputPath]");
	console.error("  node src/index.ts transform-missing [inputPath] [outputPath]");
	console.error("  node src/index.ts sync-missing [inputPath]");
	console.error("");
	console.error("Defaults:");
	console.error("  transform:         input=dist/input.json output=dist/transformed.json");
	console.error("  fetch:             input=dist/transformed.json output=dist/releases.json");
	console.error("  sync:              input=dist/releases.json");
	console.error("  transform-missing: input=dist/missing-input.json output=dist/missing.json");
	console.error("  sync-missing:      input=dist/missing.json");
}

try {
	await main();
} catch (error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`Error: ${message}`);
	process.exitCode = 1;
}
