import {
	DEFAULT_GUILD_ID,
	isClearedSlot,
	stripInvisible,
	stripMentionsFromContent,
} from "../utils/discord.ts";
import {
	readJsonFile,
	resolveInputPath,
	resolveOutputPath,
	writeJsonFile,
} from "../utils/files.ts";
import type {
	ChangeLogAction,
	ChangeLogEntryItem,
	ChangeLogTransformOutputPayload,
	DiscordExportPayload,
	DiscordMessage,
} from "../utils/types.ts";

const DEFAULT_CHANNEL_ID = "778269331363856424";
const COLLECTIONS_CHANNEL_LINK_REGEX =
	/https?:\/\/discord\.com\/channels\/\d+\/701432222187782174\/\d+/i;
const DISCORD_CHANNEL_LINK_ONLY_REGEX = /^<?https?:\/\/discord\.com\/channels\/\d+\/\d+\/\d+>?$/i;

function mergeOrphanParagraphs(paragraphs: string[]): string[] {
	const merged: string[] = [];

	for (const raw of paragraphs) {
		const trimmed = raw.trim();
		if (!trimmed || isClearedSlot(trimmed)) continue;

		const prev = merged.at(-1);
		if (prev !== undefined) {
			const isPrevBareAdded = /^added\s*:?$/i.test(prev.trim());
			const isCurrQuote = trimmed.startsWith(">");
			const isCurrDiscordLinkOnly = DISCORD_CHANNEL_LINK_ONLY_REGEX.test(trimmed);
			const isCurrSinglePrevLine = !trimmed.includes("\n") && /^prev\s*=/i.test(trimmed);

			if ((isPrevBareAdded && isCurrQuote) || isCurrDiscordLinkOnly || isCurrSinglePrevLine) {
				merged[merged.length - 1] = `${prev}\n${trimmed}`;
				continue;
			}
		}

		merged.push(trimmed);
	}

	return merged;
}

function classifyAction(
	firstLine: string,
	block: string,
	sawAddedHeading: boolean,
): ChangeLogAction {
	if (sawAddedHeading || /^(?:\+\s*)?(?:>\s*)?added\b/i.test(firstLine)) {
		return "added";
	}
	if (/^re-?tagged\b/i.test(firstLine)) {
		return "retagged";
	}
	if (
		/^removed\b/i.test(firstLine) ||
		/\b(?:thus\s+removed|removed\s+from\s+the\s+chan)\b/i.test(block)
	) {
		return "removed";
	}
	if (/^(?:changed|renamed|moved|moving)\b/i.test(firstLine)) {
		return "changed";
	}
	if (/^(?:replaced|fixed|re-?uploaded|updated|\+|also,\s*i\s+added\s+scans)/i.test(firstLine)) {
		return "updated";
	}
	return "other";
}

function extractCircleName(
	releases: string[],
	boldCircleName: string | null,
	firstLine: string,
): string | null {
	for (const rel of releases) {
		const match = rel.match(/^(?:\[[^\]]+\]\s*)+(.+?)\s+[—–-]\s+/);
		if (match?.[1]) {
			const name = match[1].trim();
			if (name) return name;
		}
	}

	if (boldCircleName) {
		return boldCircleName;
	}

	const boldHeaderMatch = firstLine.match(/^\*\*(.+?)\*\*(?:\s*-.*)?$/);
	if (boldHeaderMatch?.[1]) {
		const name = boldHeaderMatch[1].trim();
		if (name && !isClearedSlot(name)) return name;
	}

	const retaggedMatch = firstLine.match(
		/^re-?tagged\s+existing\s+(.+?)(?:\s+rips?(?:\/folders)?.*|\s*$)/i,
	);
	if (retaggedMatch?.[1]) {
		const name = retaggedMatch[1].trim();
		if (name) return name;
	}

	const quotedCircleMatch = firstLine.match(/^(?:changed|moving\s+the)\s+[`'"](.+?)[`'"]/i);
	if (quotedCircleMatch?.[1]) {
		const name = quotedCircleMatch[1].trim();
		if (name) return name;
	}

	return null;
}

function parseChangeLogBlock(
	block: string,
	messageId: string,
	messageIndex: number,
	postedAt: string,
	guildId: string,
	channelId: string,
): ChangeLogEntryItem | null {
	const collectionMatch = block.match(COLLECTIONS_CHANNEL_LINK_REGEX);
	const collectionLink = collectionMatch?.[0] ?? null;

	const lines = block.split(/\r?\n/).map((l) => stripInvisible(l).trim());
	const firstLine = lines.find((l) => l.length > 0) ?? "";

	let sawAddedHeading = false;
	let boldCircleName: string | null = null;
	let previousFormat: string | null = null;
	const releases: string[] = [];
	const noteLines: string[] = [];

	for (const line of lines) {
		if (!line || isClearedSlot(line)) continue;

		if (/^added\s*:?$/i.test(line)) {
			sawAddedHeading = true;
			continue;
		}

		if (collectionLink && (line === collectionLink || line === `<${collectionLink}>`)) {
			continue;
		}

		const prevMatch = line.match(/^prev\s*=\s*(.+)$/i);
		if (prevMatch) {
			const rawPrev = prevMatch[1].trim();
			const pipeIdx = rawPrev.indexOf("|");
			if (pipeIdx !== -1) {
				const left = rawPrev.slice(0, pipeIdx).trim();
				const right = rawPrev.slice(pipeIdx + 1).trim();
				if (left) previousFormat = left;
				if (
					right &&
					(!collectionLink ||
						(right !== collectionLink && right !== `<${collectionLink}>`))
				) {
					noteLines.push(right);
				}
			} else if (rawPrev) {
				previousFormat = rawPrev;
			}
			continue;
		}

		if (line.startsWith(">")) {
			const quoted = line.replace(/^>\s*/, "").trim();
			if (!quoted) continue;

			const boldMatch = quoted.match(/^\*\*(.+?)\*\*$/);
			if (boldMatch?.[1]) {
				const candidate = boldMatch[1].trim();
				if (candidate && !isClearedSlot(candidate)) {
					boldCircleName = boldCircleName ?? candidate;
				}
				continue;
			}

			if (sawAddedHeading || quoted.startsWith("[") || quoted.includes(" — ")) {
				releases.push(quoted);
			} else {
				noteLines.push(quoted);
			}
			continue;
		}

		let cleanedLine = line;
		if (collectionLink) {
			cleanedLine = cleanedLine
				.replace(`<${collectionLink}>`, "")
				.replace(collectionLink, "")
				.trim();
		}

		if (cleanedLine.length > 0) {
			noteLines.push(cleanedLine);
		}
	}

	const notes = noteLines.length > 0 ? noteLines.join("\n").trim() : null;
	const action = classifyAction(firstLine, block, sawAddedHeading);
	const circleName = extractCircleName(releases, boldCircleName, firstLine);

	if (releases.length === 0 && !notes && !circleName && !collectionLink) {
		return null;
	}

	return {
		messageId,
		messageIndex,
		discordLink: `https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
		collectionLink,
		postedAt,
		action,
		circleName,
		releases,
		previousFormat,
		notes,
	};
}

function collectChangeLogEntries(
	messages: DiscordMessage[],
	guildId: string,
	channelId: string,
): ChangeLogEntryItem[] {
	const entries: ChangeLogEntryItem[] = [];

	for (const message of messages) {
		if (message.isPinned === true) continue;

		const messageType = typeof message.type === "string" ? message.type : "Default";
		if (messageType === "ChannelPinnedMessage") continue;

		const messageId = typeof message.id === "string" ? message.id.trim() : "";
		const postedAt = typeof message.timestamp === "string" ? message.timestamp.trim() : "";
		if (!messageId || !postedAt || Number.isNaN(Date.parse(postedAt))) continue;

		const rawContent = typeof message.content === "string" ? message.content : "";
		const cleanedContent = stripMentionsFromContent(rawContent, message.mentions);
		if (!cleanedContent || isClearedSlot(cleanedContent)) continue;

		const rawParagraphs = cleanedContent.split(/\r?\n\s*\r?\n+/);
		const blocks = mergeOrphanParagraphs(rawParagraphs);

		let messageIndex = 0;
		for (const block of blocks) {
			const entry = parseChangeLogBlock(
				block,
				messageId,
				messageIndex,
				postedAt,
				guildId,
				channelId,
			);
			if (entry) {
				entries.push(entry);
				messageIndex += 1;
			}
		}
	}

	return entries;
}

export async function transformChangeLog(inputArg?: string, outputArg?: string): Promise<void> {
	const inputPath = resolveInputPath(inputArg, "dist/change-log/input.json");
	const outputPath = resolveOutputPath(outputArg, "dist/change-log/transformed.json");
	const inputJson = await readJsonFile<DiscordExportPayload>(inputPath);

	if (!Array.isArray(inputJson.messages)) {
		throw new Error("Invalid input JSON: expected top-level 'messages' array.");
	}

	const guildId =
		typeof inputJson.guild?.id === "string" && inputJson.guild.id.trim().length > 0
			? inputJson.guild.id.trim()
			: DEFAULT_GUILD_ID;
	const channelId =
		typeof inputJson.channel?.id === "string" && inputJson.channel.id.trim().length > 0
			? inputJson.channel.id.trim()
			: DEFAULT_CHANNEL_ID;

	const entries = collectChangeLogEntries(
		inputJson.messages as DiscordMessage[],
		guildId,
		channelId,
	);

	const outputJson: ChangeLogTransformOutputPayload = {
		guildId,
		channelId,
		entries,
	};

	await writeJsonFile(outputPath, outputJson);

	const actionCounts = new Map<ChangeLogAction, number>();
	let totalReleases = 0;
	let withCircle = 0;
	let withCollectionLink = 0;

	for (const entry of entries) {
		actionCounts.set(entry.action, (actionCounts.get(entry.action) ?? 0) + 1);
		totalReleases += entry.releases.length;
		if (entry.circleName) withCircle += 1;
		if (entry.collectionLink) withCollectionLink += 1;
	}

	const actionSummary = [...actionCounts.entries()]
		.map(([action, count]) => `${action}=${count}`)
		.join(", ");

	console.log(
		`Wrote ${entries.length} change-log entries (${totalReleases} releases, ${withCircle} with circleName, ${withCollectionLink} with collectionLink; ${actionSummary}) to ${outputPath}`,
	);
}
