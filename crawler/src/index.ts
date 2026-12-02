import { fetchReleases } from "./collections/fetch.ts";
import { start } from "./collections/start.ts";
import { sync } from "./collections/sync.ts";
import { transform } from "./collections/transform.ts";
import { syncMissing } from "./missing/sync.ts";
import { transformMissing } from "./missing/transform.ts";
import { formatDuration } from "./utils/index.ts";

import "./utils/prelude.ts";

async function main(): Promise<void> {
	const stamp = performance.now();

	const args = process.argv.slice(2);
	const normalizedArgs = args.filter((arg) => arg !== "--");
	const [subcommand, action, inputArg, outputArg] = normalizedArgs;

	switch (subcommand) {
		case "collections":
			switch (action) {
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
			break;
		case "missing":
			switch (action) {
				case "transform":
					await transformMissing(inputArg, outputArg);
					break;
				case "sync":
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
	console.error("  node src/index.ts collections start");
	console.error("  node src/index.ts collections transform [inputPath] [outputPath]");
	console.error("  node src/index.ts collections fetch [inputPath] [outputPath]");
	console.error("  node src/index.ts collections sync [inputPath]");
	console.error("  node src/index.ts missing transform [inputPath] [outputPath]");
	console.error("  node src/index.ts missing sync [inputPath]");
	console.error("");
	console.error("Defaults:");
	console.error("  collections transform: input=dist/collections/input.json output=dist/collections/transformed.json");
	console.error("  collections fetch:     input=dist/collections/transformed.json output=dist/collections/releases.json");
	console.error("  collections sync:      input=dist/collections/releases.json");
	console.error("  missing transform:     input=dist/missing/input.json output=dist/missing/transformed.json");
	console.error("  missing sync:          input=dist/missing/transformed.json");
}

try {
	await main();
} catch (error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`Error: ${message}`);
	process.exitCode = 1;
}
