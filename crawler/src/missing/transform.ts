import {
	readJsonFile,
	resolveInputPath,
	resolveOutputPath,
	writeJsonFile,
} from "../utils/files.ts";
import type {
	MissingDiscographyEntry,
	MissingFormat,
	MissingMessage,
	MissingReleaseEntry,
	MissingTransformInputPayload,
	MissingTransformOutputPayload,
} from "../utils/types.ts";

const DEFAULT_GUILD_ID = "505438028441845795";
const DEFAULT_CHANNEL_ID = "790914061066829824";

const INVISIBLE_CHARS_REGEX = /[\uFEFF\u2068\u2069\u200B]/g;
const CLEARED_SLOT_REGEX = /^(?:\*\*\s*\*\*|\*{1,3}|▬+|-+|_+)$/;
const RESERVATION_SLOT_REGEX = /^(?:\.+|\/+|\(\.+\))$/;
const BOLD_LINE_REGEX = /^\*{2,3}\s*(.+?)\s*\*{2,3}(.*)$/;
const SECTION_HEADER_REGEX = /__([^_\n]+)__/g;
const CODE_BLOCK_REGEX = /```([\s\S]*?)```/g;

type FormatState = {
	format: MissingFormat;
	formatLabel: string;
};

type MutableEntry = {
	circleName: string;
	messageId: string;
	messageIndex: number;
	messageIds: string[];
	discordLink: string;
	releases: MissingReleaseEntry[];
	notesParts: string[];
	currentFormat: FormatState;
};

type ParsedHeader = {
	circleName: string;
	defaultFormat: FormatState;
	remainderBody: string | null;
};

function stripInvisible(value: string): string {
	return value.replace(INVISIBLE_CHARS_REGEX, "");
}

function cleanCircleName(raw: string): string {
	return stripInvisible(raw)
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

function inferHeaderFormat(headerInner: string): FormatState {
	if (/100%/i.test(headerInner)) {
		return { format: "log100", formatLabel: "100% Log" };
	}
	if (/lossless/i.test(headerInner) && !/discog/i.test(headerInner.replace(/lossless/gi, ""))) {
		return { format: "lossless", formatLabel: "Lossless" };
	}
	return { format: "any", formatLabel: "Any Format" };
}

function extractCircleFromBoldInner(inner: string, allowPlainBold: boolean): string | null {
	const trimmed = stripInvisible(inner).trim();
	if (!trimmed) return null;
	if (/^(?:notes?|missing\s+commercial\s+releases)\b/i.test(trimmed)) return null;

	const patterns: RegExp[] = [
		/discog\w*\s+of\s+(.+)$/i,
		/^missin\w*\s+(?:[a-z]+\s+){0,2}(?:for|from)\s+(?:a\s+|the\s+)?discog\w*\s+(.+)$/i,
		/^missin\w*\s+(?:[a-z]+\s+){0,2}for\s+(.+?)'s\s+discog\w*$/i,
		/^missin\w*\s+(?:[a-z]+\s+){0,2}(?:from|of|for)\s+(.+?)\s+(?:to\s+complete|for\s+a)\b/i,
		/^missin\w*\s+(.+?)\s+(?:releases?|albums?)\s+for\s+a\b/i,
		/^missin\w*\s+(?:[a-z]+\s+)?for\s+(?:a\s+)?(.+)$/i,
	];

	for (const pattern of patterns) {
		const match = trimmed.match(pattern);
		if (match?.[1]) {
			const name = cleanCircleName(match[1]);
			if (name.length > 0) return name;
		}
	}

	if (allowPlainBold && !/^missin\w*\b/i.test(trimmed)) {
		const name = cleanCircleName(trimmed);
		if (name.length > 0) return name;
	}

	return null;
}

function parseCircleHeader(line: string, allowPlainBold: boolean): ParsedHeader | null {
	const cleaned = stripInvisible(line).trim();
	if (!cleaned || CLEARED_SLOT_REGEX.test(cleaned)) return null;

	const boldMatch = cleaned.match(BOLD_LINE_REGEX);
	if (!boldMatch) return null;

	const inner = boldMatch[1];
	const trailing = stripInvisible(boldMatch[2] ?? "").trim();

	const baseCircleName = extractCircleFromBoldInner(inner, allowPlainBold);
	if (!baseCircleName) return null;

	let circleName = baseCircleName;
	let remainderBody: string | null = null;

	if (trailing) {
		if (trailing.startsWith("```") || trailing.startsWith("__")) {
			remainderBody = trailing;
		} else {
			const parenMatch = trailing.match(/^(\([^)]+\))(.*)$/);
			if (parenMatch) {
				circleName = `${circleName} ${parenMatch[1].trim()}`;
				const rest = parenMatch[2].trim();
				if (rest) remainderBody = rest;
			} else if (!allowPlainBold || trailing.includes("```") || trailing.includes("__")) {
				remainderBody = trailing;
			}
		}
	}

	return {
		circleName: cleanCircleName(circleName),
		defaultFormat: inferHeaderFormat(inner),
		remainderBody,
	};
}

function classifyFormat(rawLabel: string): FormatState {
	const cleaned = stripInvisible(rawLabel).replace(/\*+/g, "").replace(/\s+/g, " ").trim();

	if (/any\s*(?:format|quality)/i.test(cleaned)) {
		const suffix = cleaned.replace(/^.*any\s*(?:format|quality)\s*[:-]?\s*/i, "").trim();
		return {
			format: "any",
			formatLabel: suffix
				? `Any Format (${suffix.replace(/^\((.+)\)$/, "$1")})`
				: "Any Format",
		};
	}

	if (/100%|\blog\b/i.test(cleaned)) {
		const parenMatch = cleaned.match(/\(([^)]+)\)/);
		return {
			format: "log100",
			formatLabel:
				parenMatch && !/100%/i.test(parenMatch[1])
					? `100% Log (${parenMatch[1].trim()})`
					: "100% Log",
		};
	}

	if (/los+l?es+s?/i.test(cleaned)) {
		const suffix = cleaned
			.replace(/^(?:in\s+)?los+l?es+s?(?:\s+format)?\s*[:-]?\s*/i, "")
			.trim();
		return {
			format: "lossless",
			formatLabel: suffix ? `Lossless (${suffix.replace(/^\((.+)\)$/, "$1")})` : "Lossless",
		};
	}

	return {
		format: "other",
		formatLabel: cleaned || "Other",
	};
}

function cleanNoteSegment(rawText: string): string | null {
	const withoutHeaders = stripInvisible(rawText).replace(SECTION_HEADER_REGEX, "");
	const lines = withoutHeaders
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !CLEARED_SLOT_REGEX.test(l));

	if (lines.length === 0) return null;
	return lines.join("\n");
}

function parseBodyIntoEntry(body: string, entry: MutableEntry): void {
	let lastIndex = 0;

	for (const match of body.matchAll(CODE_BLOCK_REGEX)) {
		const matchIndex = match.index ?? 0;
		const before = body.slice(lastIndex, matchIndex);

		for (const sectionMatch of before.matchAll(SECTION_HEADER_REGEX)) {
			entry.currentFormat = classifyFormat(sectionMatch[1]);
		}

		const noteBefore = cleanNoteSegment(before);
		if (noteBefore) {
			entry.notesParts.push(noteBefore);
		}

		const blockContent = stripInvisible(match[1] ?? "");
		const blockLines = blockContent
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter((l) => l.length > 0);

		for (const line of blockLines) {
			entry.releases.push({
				format: entry.currentFormat.format,
				formatLabel: entry.currentFormat.formatLabel,
				content: line,
				position: entry.releases.length,
			});
		}

		lastIndex = matchIndex + match[0].length;
	}

	const trailing = body.slice(lastIndex);
	for (const sectionMatch of trailing.matchAll(SECTION_HEADER_REGEX)) {
		entry.currentFormat = classifyFormat(sectionMatch[1]);
	}

	const noteAfter = cleanNoteSegment(trailing);
	if (noteAfter) {
		entry.notesParts.push(noteAfter);
	}
}

function splitMessageSegments(
	content: string,
	hasCodeBlock: boolean,
): Array<{ header: ParsedHeader | null; body: string }> {
	const lines = content.split(/\r?\n/);
	const segments: Array<{ header: ParsedHeader | null; bodyLines: string[] }> = [];

	let inCodeBlock = false;
	let sawMeaningfulLine = false;
	let currentHeader: ParsedHeader | null = null;
	let currentBodyLines: string[] = [];

	for (const rawLine of lines) {
		const line = stripInvisible(rawLine);
		const trimmed = line.trim();

		const fenceCount = (line.match(/```/g) ?? []).length;
		const wasInCodeBlock = inCodeBlock;
		if (fenceCount % 2 === 1) {
			inCodeBlock = !inCodeBlock;
		}

		if (!wasInCodeBlock) {
			const isFirstMeaningful =
				!sawMeaningfulLine && trimmed.length > 0 && !CLEARED_SLOT_REGEX.test(trimmed);
			const parsedHeader = parseCircleHeader(line, isFirstMeaningful && hasCodeBlock);

			if (parsedHeader) {
				if (currentHeader !== null || currentBodyLines.some((l) => l.trim().length > 0)) {
					segments.push({ header: currentHeader, bodyLines: currentBodyLines });
				}
				currentHeader = parsedHeader;
				currentBodyLines = parsedHeader.remainderBody ? [parsedHeader.remainderBody] : [];
				sawMeaningfulLine = true;
				continue;
			}
		}

		if (trimmed.length > 0 && !CLEARED_SLOT_REGEX.test(trimmed)) {
			sawMeaningfulLine = true;
		}
		currentBodyLines.push(rawLine);
	}

	if (currentHeader !== null || currentBodyLines.some((l) => l.trim().length > 0)) {
		segments.push({ header: currentHeader, bodyLines: currentBodyLines });
	}

	return segments.map((s) => ({
		header: s.header,
		body: s.bodyLines.join("\n"),
	}));
}

function collectMissingDiscographies(
	messages: MissingMessage[],
	guildId: string,
	channelId: string,
): MissingDiscographyEntry[] {
	const entries: MutableEntry[] = [];
	let lastEntry: MutableEntry | null = null;

	for (const message of messages) {
		if (message.isPinned === true) continue;
		const messageId = typeof message.id === "string" ? message.id.trim() : "";
		const rawContent = typeof message.content === "string" ? message.content : "";
		const trimmed = stripInvisible(rawContent).trim();

		if (!messageId || !trimmed) {
			lastEntry = null;
			continue;
		}

		if (CLEARED_SLOT_REGEX.test(trimmed)) {
			lastEntry = null;
			continue;
		}

		const hasCodeBlock = trimmed.includes("```");
		if (
			RESERVATION_SLOT_REGEX.test(trimmed) ||
			(!hasCodeBlock && /placeholder/i.test(trimmed))
		) {
			continue;
		}

		const segments = splitMessageSegments(rawContent, hasCodeBlock);
		const hasAnyHeader = segments.some((s) => s.header !== null);

		if (hasAnyHeader) {
			let messageIndex = 0;
			for (const segment of segments) {
				if (!segment.header) {
					if (lastEntry) {
						parseBodyIntoEntry(segment.body, lastEntry);
					}
					continue;
				}

				const entry: MutableEntry = {
					circleName: segment.header.circleName,
					messageId,
					messageIndex,
					messageIds: [messageId],
					discordLink: `https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
					releases: [],
					notesParts: [],
					currentFormat: segment.header.defaultFormat,
				};

				parseBodyIntoEntry(segment.body, entry);
				entries.push(entry);
				lastEntry = entry;
				messageIndex += 1;
			}
		} else if (lastEntry) {
			if (!lastEntry.messageIds.includes(messageId)) {
				lastEntry.messageIds.push(messageId);
			}
			parseBodyIntoEntry(rawContent, lastEntry);
		}
	}

	return entries
		.map((entry) => ({
			circleName: entry.circleName,
			messageId: entry.messageId,
			messageIndex: entry.messageIndex,
			messageIds: entry.messageIds,
			discordLink: entry.discordLink,
			releases: entry.releases,
			notes: entry.notesParts.length > 0 ? entry.notesParts.join("\n\n") : null,
		}))
		.filter((entry) => entry.releases.length > 0 || entry.notes !== null);
}

export async function transformMissing(inputArg?: string, outputArg?: string): Promise<void> {
	const inputPath = resolveInputPath(inputArg, "dist/missing/input.json");
	const outputPath = resolveOutputPath(outputArg, "dist/missing/transformed.json");
	const inputJson = await readJsonFile<MissingTransformInputPayload>(inputPath);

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

	const discographies = collectMissingDiscographies(
		inputJson.messages as MissingMessage[],
		guildId,
		channelId,
	);

	const outputJson: MissingTransformOutputPayload = {
		guildId,
		channelId,
		discographies,
	};

	await writeJsonFile(outputPath, outputJson);

	const totalReleases = discographies.reduce((sum, entry) => sum + entry.releases.length, 0);
	const withNotes = discographies.filter((entry) => entry.notes !== null).length;
	console.log(
		`Wrote ${discographies.length} missing discographies (${totalReleases} releases, ${withNotes} with notes) to ${outputPath}`,
	);
}
