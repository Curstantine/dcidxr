import { pushChangeLog } from "./change-log/push.ts";
import { transformChangeLog } from "./change-log/transform.ts";
import { crawlReleases } from "./collections/crawl.ts";
import { pushCollections } from "./collections/push.ts";
import { transform } from "./collections/transform.ts";
import { pushMissing } from "./missing/push.ts";
import { transformMissing } from "./missing/transform.ts";
import { downloadSharingImages } from "./sharing/download-images.ts";
import { pushSharing } from "./sharing/push.ts";
import { transformSharing } from "./sharing/transform.ts";
import { uploadSharingImages } from "./sharing/upload-images.ts";
import { type CrawlerDb, withDb } from "./utils/db.ts";
import { fetchChannelMessages, hasDiscordBotToken } from "./utils/discord-fetch.ts";
import { formatDuration, formatError } from "./utils/index.ts";
import { hasR2Config } from "./utils/r2.ts";
import type { ChannelGroup } from "./utils/types.ts";

import "./utils/prelude.ts";

type CommandHandler = (inputArg?: string, outputArg?: string) => Promise<void>;
type PipelineStep = { label: string; run: () => Promise<void> };

const ALL_GROUPS: readonly ChannelGroup[] = [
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
		fetch: (outputArg, channelIdArg) => fetchChannelMessages(channel, outputArg, channelIdArg),
		transform: (inputArg, outputArg) => transformSharing(channel, inputArg, outputArg),
		"download-images": async (inputArg, outputArg) => {
			await downloadSharingImages(channel, inputArg, outputArg);
		},
		"upload-images": (inputArg, outputArg) => uploadSharingImages(channel, inputArg, outputArg),
		images: async (inputArg, outputArg) => {
			const manifestPath = await downloadSharingImages(channel, inputArg);
			await uploadSharingImages(channel, inputArg, outputArg, manifestPath);
		},
		push: (inputArg) => pushSharing(channel, inputArg),
	};
}

const COMMANDS: Record<ChannelGroup, Record<string, CommandHandler>> = {
	collections: {
		all: () => runGroupAll("collections"),
		fetch: (outputArg, channelIdArg) =>
			fetchChannelMessages("collections", outputArg, channelIdArg),
		transform: (inputArg, outputArg) => transform(inputArg, outputArg),
		crawl: (inputArg, outputArg) => crawlReleases(inputArg, outputArg),
		push: (inputArg) => pushCollections(inputArg),
	},
	missing: {
		all: () => runGroupAll("missing"),
		fetch: (outputArg, channelIdArg) =>
			fetchChannelMessages("missing", outputArg, channelIdArg),
		transform: (inputArg, outputArg) => transformMissing(inputArg, outputArg),
		push: (inputArg, outputArg) => pushMissing(inputArg, outputArg),
	},
	misc: createSharingCommands("misc"),
	ost: createSharingCommands("ost"),
	upload: createSharingCommands("upload"),
	"change-log": {
		all: () => runGroupAll("change-log"),
		fetch: (outputArg, channelIdArg) =>
			fetchChannelMessages("change-log", outputArg, channelIdArg),
		transform: (inputArg, outputArg) => transformChangeLog(inputArg, outputArg),
		push: (inputArg) => pushChangeLog(inputArg),
	},
};

function createGroupSteps(
	group: ChannelGroup,
	sharedDb: CrawlerDb,
	discordConfigured: boolean,
	r2Configured: boolean,
	scope: string,
): PipelineStep[] {
	const fetchStep: PipelineStep = discordConfigured
		? { label: `${group} fetch`, run: () => fetchChannelMessages(group) }
		: {
				label: `${group} fetch (skipped)`,
				run: async () => {
					console.log(
						`[${scope}] Skipping ${group} Discord fetch (DISCORD_BOT_TOKEN not configured).`,
					);
				},
			};

	switch (group) {
		case "collections":
			return [
				fetchStep,
				{ label: "collections transform", run: () => transform() },
				{ label: "collections crawl", run: () => crawlReleases() },
				{ label: "collections push", run: () => pushCollections(undefined, sharedDb) },
			];
		case "missing":
			return [
				fetchStep,
				{ label: "missing transform", run: () => transformMissing() },
				{ label: "missing push", run: () => pushMissing(undefined, undefined, sharedDb) },
			];
		case "misc":
		case "ost":
		case "upload":
			return [
				fetchStep,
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
				{ label: `${group} push`, run: () => pushSharing(group, undefined, sharedDb) },
			];
		case "change-log":
			return [
				fetchStep,
				{ label: "change-log transform", run: () => transformChangeLog() },
				{ label: "change-log push", run: () => pushChangeLog(undefined, sharedDb) },
			];
	}
}

async function runSteps(scope: string, steps: PipelineStep[]): Promise<void> {
	for (const step of steps) {
		console.log(`\n=== [${scope}] ${step.label} ===`);
		await step.run();
	}
}

async function runGroupAll(group: ChannelGroup): Promise<void> {
	const discordConfigured = hasDiscordBotToken();
	const r2Configured = hasR2Config();
	await withDb(async (sharedDb) => {
		const steps = createGroupSteps(group, sharedDb, discordConfigured, r2Configured, group);
		await runSteps(group, steps);
	});
}

async function runAll(): Promise<void> {
	const discordConfigured = hasDiscordBotToken();
	const r2Configured = hasR2Config();
	await withDb(async (sharedDb) => {
		const steps = ALL_GROUPS.flatMap((group) =>
			createGroupSteps(group, sharedDb, discordConfigured, r2Configured, "all"),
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
		subcommand && subcommand in COMMANDS ? COMMANDS[subcommand as ChannelGroup] : undefined;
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
	console.error("  node src/index.ts collections fetch [outputPath] [channelId]");
	console.error("  node src/index.ts collections transform [inputPath] [outputPath]");
	console.error("  node src/index.ts collections crawl [inputPath] [outputPath]");
	console.error("  node src/index.ts collections push [inputPath]");
	console.error("  node src/index.ts missing all");
	console.error("  node src/index.ts missing fetch [outputPath] [channelId]");
	console.error("  node src/index.ts missing transform [inputPath] [outputPath]");
	console.error("  node src/index.ts missing push [inputPath]");
	console.error("  node src/index.ts <misc|ost|upload> all");
	console.error("  node src/index.ts <misc|ost|upload> fetch [outputPath] [channelId]");
	console.error("  node src/index.ts <misc|ost|upload> transform [inputPath] [outputPath]");
	console.error(
		"  node src/index.ts <misc|ost|upload> download-images [inputPath] [manifestPath]",
	);
	console.error("  node src/index.ts <misc|ost|upload> upload-images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> images [inputPath] [outputPath]");
	console.error("  node src/index.ts <misc|ost|upload> push [inputPath]");
	console.error("  node src/index.ts change-log all");
	console.error("  node src/index.ts change-log fetch [outputPath] [channelId]");
	console.error("  node src/index.ts change-log transform [inputPath] [outputPath]");
	console.error("  node src/index.ts change-log push [inputPath]");
	console.error("");
	console.error("Defaults:");
	console.error(
		"  <group> fetch:               output=dist/<group>/input.json channelId=<default channel>",
	);
	console.error(
		"  collections transform:       input=dist/collections/input.json output=dist/collections/transformed.json",
	);
	console.error(
		"  collections crawl:           input=dist/collections/transformed.json output=dist/collections/releases.json",
	);
	console.error("  collections push:            input=dist/collections/releases.json");
	console.error(
		"  missing transform:           input=dist/missing/input.json output=dist/missing/transformed.json",
	);
	console.error("  missing push:                input=dist/missing/transformed.json");
	console.error(
		"  <channel> transform:         input=dist/<channel>/input.json output=dist/<channel>/transformed.json",
	);
	console.error(
		"  <channel> download-images:   input=dist/<channel>/transformed.json manifest=dist/<channel>/images-manifest.json",
	);
	console.error(
		"  <channel> upload-images:     input=dist/<channel>/transformed.json output=dist/<channel>/images.json",
	);
	console.error("  <channel> push:              input=dist/<channel>/transformed.json");
	console.error(
		"  change-log transform:        input=dist/change-log/input.json output=dist/change-log/transformed.json",
	);
	console.error("  change-log push:             input=dist/change-log/transformed.json");
}

try {
	await main();
} catch (error: unknown) {
	console.error(`Error: ${formatError(error)}`);
	process.exitCode = 1;
}
