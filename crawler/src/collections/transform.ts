import { isClearedSlot, stripInvisible } from "../utils/discord.ts";
import { readJsonFile, resolvePath, writeJsonFile } from "../utils/files.ts";
import type {
	DiscordExportPayload,
	DiscordMessage,
	GroupBase,
	TransformOutputPayload,
} from "../utils/types.ts";

const MISSING_CHANNEL_ID = "790914061066829824";
const MEGA_LINK_REGEX = /https?:\/\/(?:www\.)?mega\.(?:nz|co\.nz)\/[^\s)>]+/gi;
const DISCORD_LINK_REGEX = /\/channels\/\d+\/(\d+)\/(\d+)/g;
const BOLD_HEADER_REGEX = /^\*{2,3}\s*(.+?)\s*\*{2,3}(.*)$/;
const STATUS_LINE_REGEX = /^Stat(?:us|s)(?:\s*\([^)]*\))?\s*:\s*(.+)$/i;
const LINK_LINE_REGEX = /^Links?(?:\s*\([^)]*\))?\s*:/i;
const MISSING_LINE_REGEX = /^Missing(?:\s*\([^)]*\))?\s*:/i;
const STATUS_UPDATE_REGEX = /-\s*(?:Last\s+)?Updat\w*\s*:?\s*(.+)$/i;
const TRAILING_DATE_REGEX = /-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*$/;
const NON_CIRCLE_BOLD_REGEX =
	/^(?:faq|note|notes|update|updates|warning|info|rules?|status|link|links|missing|(?:part|vol\.?|disc|cd)\s*\d+)\b\s*:?$/i;
const URL_START_REGEX = /^<?https?:\/\//i;

type MutableGroup = {
	links: Set<string>;
	messageId: string | null;
	missingMessageId: string | null;
	status: string | null;
	statusMeta: string | null;
};

function normalizeCircleName(rawName: string): string {
	return rawName.trim();
}

function normalizeStatus(rawStatus: string): string | null {
	const normalized = rawStatus
		.replace(/^[:\-\s]+/, "")
		.replace(/\s+/g, " ")
		.trim();

	if (normalized.length === 0) {
		return null;
	}

	const compact = normalized.toLowerCase().replace(/[^a-z]/g, "");

	if (compact.startsWith("incomplete") || compact.startsWith("incompleted")) {
		return "incomplete";
	}

	if (compact.startsWith("missing")) {
		return "missing";
	}

	if (
		compact.startsWith("completed") ||
		compact.startsWith("complete") ||
		compact.endsWith("completed") ||
		compact.startsWith("compelted")
	) {
		return "completed";
	}

	return normalized;
}

function parseStatusLine(line: string): {
	status: string | null;
	statusMeta: string | null;
} | null {
	const match = line.match(STATUS_LINE_REGEX);
	if (!match) {
		return null;
	}

	const value = match[1].trim();
	const updatedMatch = value.match(STATUS_UPDATE_REGEX) ?? value.match(TRAILING_DATE_REGEX);

	const withoutUpdate = updatedMatch
		? value.slice(0, Math.max(0, updatedMatch.index ?? value.length)).trim()
		: value;

	const metaMatch = withoutUpdate.match(/\[([^\]]+)\]/);
	const statusMeta = metaMatch?.[1].trim() ?? null;

	const withoutMeta = withoutUpdate.replace(/\[[^\]]+\]/g, " ");
	const status = normalizeStatus(withoutMeta.replace(/_/g, " "));

	return { status, statusMeta };
}

function getOrCreateGroup(groups: Map<string, MutableGroup>, circle: string): MutableGroup {
	const existing = groups.get(circle);
	if (existing) {
		return existing;
	}

	const created: MutableGroup = {
		links: new Set<string>(),
		messageId: null,
		missingMessageId: null,
		status: null,
		statusMeta: null,
	};

	groups.set(circle, created);
	return created;
}

function isFieldLine(line: string): boolean {
	return (
		STATUS_LINE_REGEX.test(line) || LINK_LINE_REGEX.test(line) || MISSING_LINE_REGEX.test(line)
	);
}

function hasCollectionSignal(line: string): boolean {
	return isFieldLine(line) || MEGA_LINK_REGEX.test(line);
}

function parseBoldHeader(line: string): string | null {
	const match = line.match(BOLD_HEADER_REGEX);
	if (!match) {
		return null;
	}

	const inner = normalizeCircleName(match[1]);
	if (inner.length === 0 || isClearedSlot(inner) || NON_CIRCLE_BOLD_REGEX.test(inner)) {
		return null;
	}

	// Ignore bold field labels like "**Note:** ..."
	if (inner.endsWith(":")) {
		return null;
	}

	return inner;
}

function splitMessageIntoBlocks(content: string): string[][] {
	const rawLines = content.split(/\r?\n/);
	const blocks: string[][] = [];
	let current: string[] = [];
	let currentHasSignal = false;

	const flush = () => {
		if (current.length > 0) {
			blocks.push(current);
			current = [];
			currentHasSignal = false;
		}
	};

	for (const rawLine of rawLines) {
		const line = stripInvisible(rawLine).trim();
		if (line.length === 0 || isClearedSlot(line)) {
			flush();
			continue;
		}

		// Start a new block on a bold circle header once the current block already has collection fields
		if (currentHasSignal && parseBoldHeader(line) !== null) {
			flush();
		}

		current.push(line);
		MEGA_LINK_REGEX.lastIndex = 0;
		if (hasCollectionSignal(line)) {
			currentHasSignal = true;
		}
	}

	flush();
	return blocks;
}

function extractBlockCircle(lines: string[]): string | null {
	for (const line of lines) {
		const boldCircle = parseBoldHeader(line);
		if (boldCircle !== null) {
			return boldCircle;
		}
	}

	// Anchor backwards: if a block has Status/Link/Missing but no bold header,
	// use the first non-field, non-URL line as the circle name.
	const firstLine = lines[0];
	if (
		firstLine &&
		!isFieldLine(firstLine) &&
		!URL_START_REGEX.test(firstLine) &&
		!firstLine.startsWith("#") &&
		!firstLine.startsWith("-")
	) {
		return normalizeCircleName(firstLine);
	}

	return null;
}

function extractMissingMessageId(line: string): string | null {
	const matches = [...line.matchAll(DISCORD_LINK_REGEX)];
	if (matches.length === 0) {
		return null;
	}

	const preferred = matches.find((m) => m[1] === MISSING_CHANNEL_ID);
	return (preferred ?? matches[0])[2] ?? null;
}

function extractBlockLinks(lines: string[]): string[] {
	const explicitLinks: string[] = [];
	const fallbackLinks: string[] = [];
	let inLinkSection = false;

	for (const line of lines) {
		if (LINK_LINE_REGEX.test(line)) {
			inLinkSection = true;
		} else if (STATUS_LINE_REGEX.test(line) || MISSING_LINE_REGEX.test(line)) {
			inLinkSection = false;
		} else if (inLinkSection && !URL_START_REGEX.test(line) && !MEGA_LINK_REGEX.test(line)) {
			inLinkSection = false;
		}

		MEGA_LINK_REGEX.lastIndex = 0;
		for (const match of line.matchAll(MEGA_LINK_REGEX)) {
			const cleanUrl = match[0].replace(/[.,;:!?'"`]+$/, "");
			if (inLinkSection) {
				explicitLinks.push(cleanUrl);
			} else {
				fallbackLinks.push(cleanUrl);
			}
		}
	}

	return explicitLinks.length > 0 ? explicitLinks : fallbackLinks;
}

function collectGroups(messages: DiscordMessage[]): GroupBase[] {
	const groups = new Map<string, MutableGroup>();

	for (const message of messages) {
		const messageId =
			typeof message.id === "string" && message.id.trim().length > 0
				? message.id.trim()
				: null;
		const content = typeof message.content === "string" ? message.content : "";
		if (!content) {
			continue;
		}

		for (const blockLines of splitMessageIntoBlocks(content)) {
			MEGA_LINK_REGEX.lastIndex = 0;
			const blockHasSignal = blockLines.some((line) => {
				MEGA_LINK_REGEX.lastIndex = 0;
				return hasCollectionSignal(line);
			});
			if (!blockHasSignal) {
				continue;
			}

			const circle = extractBlockCircle(blockLines);
			if (!circle) {
				continue;
			}

			const group = getOrCreateGroup(groups, circle);
			if (group.messageId === null && messageId !== null) {
				group.messageId = messageId;
			}

			for (const line of blockLines) {
				const parsedStatus = parseStatusLine(line);
				if (parsedStatus) {
					if (parsedStatus.status) {
						group.status = parsedStatus.status;
					}
					if (parsedStatus.statusMeta) {
						group.statusMeta = parsedStatus.statusMeta;
					}
				}

				if (MISSING_LINE_REGEX.test(line) && group.missingMessageId === null) {
					group.missingMessageId = extractMissingMessageId(line);
				}
			}

			for (const link of extractBlockLinks(blockLines)) {
				group.links.add(link);
			}
		}
	}

	return [...groups.entries()]
		.map(([circle, group]) => ({
			circle,
			links: [...group.links],
			messageId: group.messageId,
			missingMessageId: group.missingMessageId,
			status: group.status,
			statusMeta: group.statusMeta,
		}))
		.filter((group) => group.links.length > 0);
}

export async function transform(inputArg?: string, outputArg?: string): Promise<void> {
	const inputPath = resolvePath(inputArg, "dist/collections/input.json");
	const outputPath = resolvePath(outputArg, "dist/collections/transformed.json");
	const inputJson = await readJsonFile<DiscordExportPayload>(inputPath);

	if (!Array.isArray(inputJson.messages)) {
		throw new Error("Invalid input JSON: expected top-level 'messages' array.");
	}

	const groups = collectGroups(inputJson.messages as DiscordMessage[]);
	const outputJson: TransformOutputPayload = { groups };

	await writeJsonFile(outputPath, outputJson);

	const totalLinks = groups.reduce((sum, group) => sum + group.links.length, 0);
	console.log(`Wrote ${groups.length} circles and ${totalLinks} MEGA links to ${outputPath}`);
}
