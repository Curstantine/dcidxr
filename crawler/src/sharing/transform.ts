import path from "node:path";

import {
	extractUrlsWithContext,
	getHostname,
	isClearedSlot,
	isDownloadHost,
	isInfoOnlyHost,
	parseUrlParts,
	resolveDiscordIds,
	stripInvisible,
	stripMentionsFromContent,
} from "../utils/discord.ts";
import { readJsonFile, resolvePath, writeJsonFile } from "../utils/files.ts";
import type {
	DiscordAttachment,
	DiscordExportPayload,
	DiscordMessage,
	ShareChannel,
	SharedAttachmentSource,
	SharedDownloadLinkEntry,
	SharedInfoLinkEntry,
	SharedReleaseEntry,
	ShareFormatKind,
	SharingTransformOutputPayload,
} from "../utils/types.ts";

const IMAGE_EXTENSIONS = new Set([
	".jpg",
	".jpeg",
	".jif",
	".jfif",
	".png",
	".webp",
	".gif",
	".avif",
	".bmp",
	".tif",
	".tiff",
]);

const DEFAULT_CHANNEL_IDS: Record<ShareChannel, string> = {
	misc: "541811241824288779",
	ost: "542287396943822851",
	upload: "509386004944388097",
};

const COLON_LABEL_REGEX =
	/^\s*([A-Za-z0-9\s/()[\].+&'†-]{1,50}?)\s*[:：](?!\/\/)(?![A-Za-z0-9_]+[:：](?:\s|$))\s*(.*)$/;
const SPACE_LABEL_REGEX =
	/^\s*([A-Za-z0-9/.+\-[\]() ]{1,30}?)(?<!-)\s+(?:[-–—|]\s+)?((?:<)?https?:\/\/.+|\[[^\]]+\]\(https?:\/\/.+)$/i;

const DOWNLOAD_LABEL_REGEX =
	/^(?:(?:[A-Za-z0-9/.+\-[\]\s()]{1,30}\s+)?(?:dl\d*|download(?:\s+link)?)|(?:dl\d*|download(?:\s+link)?)\s+(?:flac|mp3|wav|ogg|aac|alac|\d+k?|\[[^\]]+\]|\([^)]+\))|mirror\d*|back-?up(?:\s+link)?|re-?upload|mega|gdrive|google\s*drive|pixeldrain|mediafire|gofile|link)(?:\s*[[(][^\])]*[\])])?$/i;

const INFO_LABEL_REGEX =
	/^(?:(?:\(not\)\s*)?xfd|xdf|listen\s+xfd|crossfade|preview(?:\s*\([^)]*\))?|listen|stream|sample(?:\s*\([^)]*\))?|mv|pv|trailer|site(?:\s*\([^)]*\))?|official\s*site|website|info|nfo|buy(?:\s*\/\s*(?:listen|xfd|info))?|buy\s*\([^)]*\)|purchase(?:\s+it\s+here)?(?:\s*\([^)]*\))?|store|shop|bandcamp|bc|booth|vgmdb|vocadb|discogs|itunes|apple\s*music|amazon|mora|igdb|soundcloud|sc|youtube|yt|spotify|steam|melonbooks|dlsite|thwiki|ototoy|twitter|blog|wiki|playlist|cover\s*art|art|game\s*link|listen\s*\/\s*(?:buy|free\s*dl)|xfd\s*\/\s*(?:listen|buy)|site\s*\/\s*buy|info\s*\/\s*buy)$/i;

const GENRE_LABEL_REGEX = /^\s*genres?\s*[:：]\s*(.+)$/i;
const LEGACY_FIELD_REGEX = /^\s*(name|artist|format)\s*[:：]\s*(.+)$/i;

const LOSSLESS_TOKENS =
	"flac|wav|alac|ape|aiff|dsd|sacd|tta|wv|wavpack|pcm|lossless|hi-?res|24\\s*-?\\s*bit|16\\s*-?\\s*bit";
const LOSSY_TOKENS = "mp3|aac|m4a|ogg|vorbis|opus|wma|320|v0|v2|256|192|160|128|cbr|vbr|lossy";

const AUDIO_FORMAT_KEYWORD_REGEX = new RegExp(
	`\\b(?:${LOSSLESS_TOKENS}|${LOSSY_TOKENS}|cd|cdr|web|vinyl|dvd|bd)\\b`,
	"i",
);

const LOSSLESS_REGEX = new RegExp(`\\b(?:${LOSSLESS_TOKENS})\\b`, "i");

const LOSSY_REGEX = new RegExp(`\\b(?:${LOSSY_TOKENS})\\b`, "i");

type PendingSection = {
	kind: "dl" | "info";
	label: string | null;
};

const INFO_LABEL_MAP: Record<string, string> = {
	xfd: "XFD",
	xdf: "XFD",
	"(not)xfd": "XFD",
	"(not) xfd": "XFD",
	"listen xfd": "XFD",
	crossfade: "XFD",
	preview: "Preview",
	sample: "Preview",
	listen: "Listen",
	stream: "Listen",
	mv: "MV",
	pv: "PV",
	trailer: "Trailer",
	site: "Site",
	"official site": "Site",
	website: "Site",
	info: "Info",
	nfo: "Info",
	buy: "Buy",
	"purchase it here": "Buy",
	purchase: "Buy",
	store: "Buy",
	shop: "Buy",
	bandcamp: "Bandcamp",
	bc: "Bandcamp",
	booth: "Booth",
	vgmdb: "VGMdb",
	vocadb: "VocaDB",
	discogs: "Discogs",
	itunes: "iTunes",
	"apple music": "Apple Music",
	amazon: "Amazon",
	mora: "Mora",
	igdb: "IGDB",
	soundcloud: "SoundCloud",
	sc: "SoundCloud",
	youtube: "YouTube",
	yt: "YouTube",
	spotify: "Spotify",
	steam: "Steam",
	melonbooks: "Melonbooks",
	dlsite: "DLsite",
	thwiki: "THWiki",
	ototoy: "OTOTOY",
	twitter: "Twitter",
	blog: "Blog",
	wiki: "Wiki",
	playlist: "Playlist",
	"cover art": "Cover Art",
	art: "Art",
	"game link": "Game Link",
	"buy/listen": "Buy / Listen",
	"listen/buy": "Buy / Listen",
	"buy/xfd": "Buy / XFD",
	"xfd/buy": "XFD / Buy",
	"xfd/listen": "XFD / Listen",
	"site/buy": "Site / Buy",
	"buy/info": "Buy / Info",
	"info/buy": "Info / Buy",
};

const LINK_LABEL_KEYWORD_PREFIX_REGEX =
	/^(?:dl\d*|download|xfd|xdf|preview|listen|buy|purchase|site|info|nfo|mirror|back-?up|re-?upload|shop|store|sample|sc|youtube|yt|bandcamp|bc|booth|vgmdb|vocadb|discogs|spotify|soundcloud|twitter|blog|wiki|playlist|art|cover\s*art|game\s*link|mega|gdrive|google\s*drive|pixeldrain|mediafire|gofile|stream|crossfade)\b/i;

const TRAILING_INLINE_LINK_LABELS_REGEX =
	/(?:^|\s)(?:(?:info|nfo|site|xfd|xdf|preview|listen|buy|dl\d*|download|mirror\d*|mega|gdrive|link)\s*[:：]\s*)+$/i;

const NOTES_PASSWORD_LINE_REGEX = /^\s*(?:archive\s+)?pass(?:word)?\s*[:：]/i;
const NOTES_PURE_PING_LINE_REGEX =
	/^\s*(?:pings?\s*[:：]\s*|tagging\.*\s+)?`?@(?!DS\b)(?:[^\s@'’]+(?:#\d{4})?|[^@\n]+#\d{4})`?\s*$/i;
const NOTES_INLINE_PING_REGEX =
	/(?<!\w)@(?!DS\b)(?:\d{15,22}|[A-Za-z0-9_.-]+#\d{4}|[A-Za-z0-9_.-]{2,})(?=$|\s|@|[,.;:!?)\]*`~"|])/gi;

function cleanSharingNotesLines(notesLines: string[]): string[] {
	const cleanedLines: string[] = [];

	for (const line of notesLines) {
		if (NOTES_PASSWORD_LINE_REGEX.test(line)) {
			cleanedLines.push(line);
			continue;
		}
		if (NOTES_PURE_PING_LINE_REGEX.test(line)) {
			continue;
		}

		let cleaned = line;
		let prev: string;
		do {
			prev = cleaned;
			cleaned = cleaned.replace(NOTES_INLINE_PING_REGEX, "");
		} while (cleaned !== prev);

		cleaned = cleaned.replace(/\s{2,}/g, " ").trim();
		if (
			cleaned.length === 0 ||
			/^[\s,;:-]+$/.test(cleaned) ||
			/^(?:pings?|tagging)\s*[:：.]*$/i.test(cleaned)
		) {
			continue;
		}

		cleanedLines.push(cleaned);
	}

	return cleanedLines;
}

function stripLabelFormatting(line: string): string {
	return line
		.replace(/^(?:[>\-•]+\s*)+/, "")
		.replace(/^[*_`]+\s*([^:*_`]+?)\s*([:：]?)\s*[*_`]+\s*([:：]?)/, "$1$2$3")
		.trim();
}

function isLinkLabelRemainder(text: string): boolean {
	const cleaned = text
		.replace(/^(?:[>\-•]+\s*)+/, "")
		.replace(/^[*_`~]+|[*_`~]+$/g, "")
		.trim();
	if (!cleaned) return true;
	if (DOWNLOAD_LABEL_REGEX.test(cleaned) || INFO_LABEL_REGEX.test(cleaned)) return true;
	if (!/[:：]$/.test(cleaned)) return false;
	if (/:[A-Za-z0-9_]+:$/.test(cleaned)) return false;
	if (/^(?:extra\s+|additional\s+)?notes?\s*[:：]/i.test(cleaned)) return false;

	const beforeColon = cleaned.slice(0, -1).trim();
	if (!beforeColon) return true;
	if (LINK_LABEL_KEYWORD_PREFIX_REGEX.test(beforeColon)) return true;
	return beforeColon.length <= 50 && !/[.!?]\s/.test(beforeColon);
}

function stripTrailingLinkLabels(text: string): string {
	return text.replace(TRAILING_INLINE_LINK_LABELS_REGEX, "").trim();
}

function normalizeDownloadLabel(rawLabel: string): string | null {
	const cleaned = rawLabel.replace(/\s+/g, " ").trim();
	const parenMatch = cleaned.match(/\(([^)]+)\)/);
	if (parenMatch) {
		const inner = parenMatch[1].trim();
		if (/^backup(?:\s+link)?$/i.test(inner)) return "Backup";
		if (/^flac$/i.test(inner)) return "FLAC";
		if (/^mp3$/i.test(inner)) return "MP3";
		return inner;
	}
	if (/^mirror\d*$/i.test(cleaned)) return "Mirror";
	if (/^back-?up(?:\s+link)?$/i.test(cleaned)) return "Backup";
	if (/^re-?upload$/i.test(cleaned)) return "Re-upload";
	if (/^mega$/i.test(cleaned)) return "MEGA";
	if (/^(?:gdrive|google\s*drive)$/i.test(cleaned)) return "Google Drive";
	if (/^pixeldrain$/i.test(cleaned)) return "Pixeldrain";
	if (/^mediafire$/i.test(cleaned)) return "MediaFire";
	if (/^gofile$/i.test(cleaned)) return "GoFile";
	return null;
}

function normalizeInfoLabel(rawLabel: string): string {
	const cleaned = rawLabel.replace(/\s+/g, " ").trim();
	const lower = cleaned.toLowerCase();
	if (INFO_LABEL_MAP[lower]) {
		return INFO_LABEL_MAP[lower];
	}
	const parenMatch = cleaned.match(/^buy\s*\(([^)]+)\)$/i);
	if (parenMatch) {
		return `Buy (${parenMatch[1].trim()})`;
	}
	return cleaned;
}

function stripUrlsFromLine(line: string, rawMatches: string[]): string {
	let result = line;
	for (const raw of rawMatches) {
		result = result.replace(raw, " ");
	}
	return result.replace(/\s+/g, " ").trim();
}

function resolveAuthorName(author: DiscordMessage["author"]): string | null {
	if (!author) return null;
	const name = typeof author.name === "string" ? author.name.trim() : "";
	const nickname = typeof author.nickname === "string" ? author.nickname.trim() : "";
	if (author.isBot === true || name === "Anonahira") {
		return "Anonymous";
	}
	return nickname || name || null;
}

function classifyFormatKind(
	format: string | null,
	title: string,
	downloadLinks: SharedDownloadLinkEntry[],
): ShareFormatKind {
	const primary = format ?? title;
	if (LOSSLESS_REGEX.test(primary)) return "lossless";
	if (LOSSY_REGEX.test(primary)) return "lossy";

	const linkLabels = downloadLinks.map((d) => d.label ?? "").join(" ");
	if (LOSSLESS_REGEX.test(linkLabels)) return "lossless";
	if (LOSSY_REGEX.test(linkLabels)) return "lossy";

	return "other";
}

function sliceOutMatch(value: string, match: RegExpMatchArray): string {
	const start = match.index ?? 0;
	const end = start + match[0].length;
	return `${value.slice(0, start)} ${value.slice(end)}`.replace(/\s+/g, " ").trim();
}

function parseHeadlineMetadata(
	title: string,
	legacyArtist: string | null,
	legacyName: string | null,
	legacyFormat: string | null,
	downloadLinks: SharedDownloadLinkEntry[],
): {
	event: string | null;
	artist: string | null;
	album: string | null;
	catalog: string | null;
	format: string | null;
	formatKind: ShareFormatKind;
} {
	let working = title.trim();

	let catalog: string | null = null;
	const catalogMatch = working.match(/\{([^{}]+)\}/);
	if (catalogMatch) {
		catalog = catalogMatch[1].trim() || null;
		working = sliceOutMatch(working, catalogMatch);
	}

	let format: string | null = null;
	const bracketMatches = [...working.matchAll(/\[([^[\]]+)\]/g)];
	for (let i = bracketMatches.length - 1; i >= 0; i--) {
		const candidate = bracketMatches[i][1].trim();
		if (AUDIO_FORMAT_KEYWORD_REGEX.test(candidate)) {
			format = candidate;
			working = sliceOutMatch(working, bracketMatches[i]);
			break;
		}
	}

	if (!format) {
		const parenMatches = [...working.matchAll(/\(([^()]+)\)/g)];
		for (let i = parenMatches.length - 1; i >= 0; i--) {
			const candidate = parenMatches[i][1].trim();
			if (AUDIO_FORMAT_KEYWORD_REGEX.test(candidate)) {
				format = candidate;
				working = sliceOutMatch(working, parenMatches[i]);
				break;
			}
		}
	}

	if (!format && legacyFormat) {
		format = legacyFormat;
	}

	let event: string | null = null;
	let artist: string | null = null;
	let album: string | null = null;

	const doubleBracketMatch = working.match(/^\[([^\]]+)\]\s*\[([^\]]+)\]\s*(.*)$/);
	if (doubleBracketMatch) {
		event = doubleBracketMatch[1].trim() || null;
		artist = doubleBracketMatch[2].trim() || null;
		album = doubleBracketMatch[3].trim() || null;
	} else {
		const singleBracketMatch = working.match(/^\[([^\]]+)\]\s*(.*)$/);
		if (singleBracketMatch) {
			event = singleBracketMatch[1].trim() || null;
			working = singleBracketMatch[2].trim();
		}
	}

	if (!artist) {
		const dashMatch = working.match(/^(.+?)\s+[—–-]\s+(.+)$/);
		if (dashMatch) {
			artist = dashMatch[1].trim() || null;
			album = dashMatch[2].trim() || null;
		} else if (working.length > 0) {
			album = working;
		}
	}

	if (!artist && legacyArtist) artist = legacyArtist;
	if (!album && legacyName) album = legacyName;

	const formatKind = classifyFormatKind(format, title, downloadLinks);

	return { event, artist, album, catalog, format, formatKind };
}

function addDownloadLink(
	links: SharedDownloadLinkEntry[],
	seenUrls: Set<string>,
	url: string,
	label: string | null,
): void {
	if (seenUrls.has(url)) return;
	seenUrls.add(url);
	links.push({
		label: label && label.length > 0 ? label : null,
		url,
		host: getHostname(url),
	});
}

function addInfoLink(
	links: SharedInfoLinkEntry[],
	seenUrls: Set<string>,
	url: string,
	label: string,
): void {
	if (seenUrls.has(url)) return;
	seenUrls.add(url);
	links.push({
		label: label || getHostname(url) || "Link",
		url,
	});
}

function isImageAttachment(fileName: string, url: string): boolean {
	const nameExt = path.extname(fileName).toLowerCase();
	if (nameExt) {
		return IMAGE_EXTENSIONS.has(nameExt);
	}

	try {
		const urlExt = path.extname(new URL(url).pathname).toLowerCase();
		return IMAGE_EXTENSIONS.has(urlExt);
	} catch {
		return false;
	}
}

function extractImageAttachments(
	attachments: DiscordAttachment[] | undefined,
): SharedAttachmentSource[] {
	if (!Array.isArray(attachments) || attachments.length === 0) {
		return [];
	}

	const result: SharedAttachmentSource[] = [];
	const seenIds = new Set<string>();

	for (const attachment of attachments) {
		const id = typeof attachment.id === "string" ? attachment.id.trim() : "";
		const url = typeof attachment.url === "string" ? attachment.url.trim() : "";
		if (!id || !/^https?:\/\//i.test(url) || seenIds.has(id)) {
			continue;
		}

		const fileName = typeof attachment.fileName === "string" ? attachment.fileName.trim() : "";
		if (!isImageAttachment(fileName, url)) {
			continue;
		}

		const fileSizeBytes =
			typeof attachment.fileSizeBytes === "number" &&
			Number.isFinite(attachment.fileSizeBytes) &&
			attachment.fileSizeBytes >= 0
				? attachment.fileSizeBytes
				: 0;

		seenIds.add(id);
		result.push({ id, url, fileName, fileSizeBytes });
	}

	return result;
}

export function parseSharingMessages(messages: DiscordMessage[]): SharedReleaseEntry[] {
	const releases: SharedReleaseEntry[] = [];
	const titleByMessageId = new Map<string, string>();

	for (const message of messages) {
		if (message.isPinned === true) continue;

		const messageType = typeof message.type === "string" ? message.type : "Default";
		if (messageType !== "Default" && messageType !== "Reply") continue;

		const messageId = typeof message.id === "string" ? message.id.trim() : "";
		const postedAt = typeof message.timestamp === "string" ? message.timestamp.trim() : "";
		if (!messageId || !postedAt || Number.isNaN(Date.parse(postedAt))) continue;

		const rawContent = typeof message.content === "string" ? message.content : "";
		const cleanedContent = stripMentionsFromContent(rawContent, message.mentions);
		if (!cleanedContent || isClearedSlot(cleanedContent)) continue;

		const downloadLinks: SharedDownloadLinkEntry[] = [];
		const infoLinks: SharedInfoLinkEntry[] = [];
		const seenDlUrls = new Set<string>();
		const seenInfoUrls = new Set<string>();
		const textLines: string[] = [];

		let genre: string | null = null;
		let legacyName: string | null = null;
		let legacyArtist: string | null = null;
		let legacyFormat: string | null = null;
		let pendingSection: PendingSection | null = null;

		for (const rawLine of cleanedContent.split(/\r?\n/)) {
			const line = stripInvisible(rawLine).trim();
			if (!line) {
				pendingSection = null;
				continue;
			}
			if (isClearedSlot(line)) continue;

			const genreMatch = line.match(GENRE_LABEL_REGEX);
			if (genreMatch) {
				pendingSection = null;
				const urls = extractUrlsWithContext(genreMatch[1]);
				const cleanedGenre = stripUrlsFromLine(
					genreMatch[1],
					urls.map((u) => u.rawMatch),
				);
				if (cleanedGenre) genre = cleanedGenre;
				continue;
			}

			const legacyMatch = line.match(LEGACY_FIELD_REGEX);
			if (legacyMatch && !/https?:\/\//i.test(legacyMatch[2])) {
				pendingSection = null;
				const field = legacyMatch[1].toLowerCase();
				const value = legacyMatch[2].trim();
				if (value) {
					if (field === "name") legacyName = value;
					else if (field === "artist") legacyArtist = value;
					else if (field === "format") legacyFormat = value;
				}
				continue;
			}

			const labelLine = stripLabelFormatting(line);
			const colonMatch = labelLine.match(COLON_LABEL_REGEX);
			const spaceMatch = !colonMatch ? labelLine.match(SPACE_LABEL_REGEX) : null;
			const labelCandidate =
				colonMatch?.[1]?.trim() ??
				spaceMatch?.[1]?.trim() ??
				(!/https?:\/\//i.test(labelLine) ? labelLine : null);
			const valueCandidate = colonMatch?.[2]?.trim() ?? spaceMatch?.[2]?.trim() ?? "";

			if (labelCandidate && !/^https?$/i.test(labelCandidate)) {
				const isDlLabel = DOWNLOAD_LABEL_REGEX.test(labelCandidate);
				const isInfoLabel = !isDlLabel && INFO_LABEL_REGEX.test(labelCandidate);

				if (isDlLabel || isInfoLabel) {
					const urls = extractUrlsWithContext(valueCandidate ?? "");
					const dlLabel = isDlLabel ? normalizeDownloadLabel(labelCandidate) : null;
					const infoLabel = isInfoLabel ? normalizeInfoLabel(labelCandidate) : "Info";

					if (urls.length === 0) {
						pendingSection = {
							kind: isDlLabel ? "dl" : "info",
							label: isDlLabel ? dlLabel : infoLabel,
						};
						continue;
					}

					pendingSection = null;
					const remainderText = stripUrlsFromLine(
						valueCandidate ?? "",
						urls.map((u) => u.rawMatch),
					);
					const parenNoteMatch = remainderText.match(/^\(([^)]+)\)$/);
					const trailingLabel = parenNoteMatch ? parenNoteMatch[1].trim() : null;

					for (const extracted of urls) {
						if (isDlLabel) {
							if (/^link$/i.test(labelCandidate) && isInfoOnlyHost(extracted.url)) {
								addInfoLink(
									infoLinks,
									seenInfoUrls,
									extracted.url,
									extracted.label ?? (getHostname(extracted.url) || "Link"),
								);
							} else {
								addDownloadLink(
									downloadLinks,
									seenDlUrls,
									extracted.url,
									extracted.label ?? trailingLabel ?? dlLabel,
								);
							}
						} else {
							addInfoLink(
								infoLinks,
								seenInfoUrls,
								extracted.url,
								extracted.label ?? trailingLabel ?? infoLabel,
							);
						}
					}
					continue;
				}
			}

			const urls = extractUrlsWithContext(line);
			if (urls.length > 0) {
				const remainderText = stripUrlsFromLine(
					line,
					urls.map((u) => u.rawMatch),
				);
				const parenOnlyMatch = remainderText.match(/^\(([^)]+)\)$/);
				const shortLabel = parenOnlyMatch ? parenOnlyMatch[1].trim() : null;

				if (pendingSection && (remainderText.length === 0 || shortLabel !== null)) {
					for (const extracted of urls) {
						if (pendingSection.kind === "dl") {
							addDownloadLink(
								downloadLinks,
								seenDlUrls,
								extracted.url,
								extracted.label ?? shortLabel ?? pendingSection.label,
							);
						} else {
							addInfoLink(
								infoLinks,
								seenInfoUrls,
								extracted.url,
								extracted.label ?? shortLabel ?? pendingSection.label ?? "Link",
							);
						}
					}
					continue;
				}

				pendingSection = null;
				for (const extracted of urls) {
					const parsedUrl = parseUrlParts(extracted.url);
					if (isDownloadHost(extracted.url, parsedUrl)) {
						addDownloadLink(
							downloadLinks,
							seenDlUrls,
							extracted.url,
							extracted.label ?? shortLabel,
						);
					} else {
						addInfoLink(
							infoLinks,
							seenInfoUrls,
							extracted.url,
							extracted.label ?? (parsedUrl.hostname || "Link"),
						);
					}
				}

				if (
					remainderText.length > 0 &&
					shortLabel === null &&
					!isLinkLabelRemainder(remainderText)
				) {
					const cleanedRemainder = stripTrailingLinkLabels(remainderText);
					if (cleanedRemainder.length > 0) {
						textLines.push(cleanedRemainder);
					}
				}
				continue;
			}

			pendingSection = null;
			textLines.push(line);
		}

		if (downloadLinks.length === 0) continue;

		let title = "";
		let notesLines: string[] = [];

		if (textLines.length > 0) {
			title = textLines[0];
			notesLines = textLines.slice(1);
		} else if (legacyName || legacyArtist) {
			const base = [legacyArtist, legacyName].filter(Boolean).join(" - ");
			title = legacyFormat ? `${base} [${legacyFormat}]` : base;
		} else {
			const refId =
				typeof message.reference?.messageId === "string"
					? message.reference.messageId.trim()
					: "";
			const parentTitle = refId ? titleByMessageId.get(refId) : undefined;
			if (!parentTitle) continue;
			title = `Re: ${parentTitle}`;
		}

		titleByMessageId.set(messageId, title);

		const meta = parseHeadlineMetadata(
			title,
			legacyArtist,
			legacyName,
			legacyFormat,
			downloadLinks,
		);

		const cleanedNotesLines = cleanSharingNotesLines(notesLines);
		const attachments = extractImageAttachments(message.attachments);

		releases.push({
			messageId,
			postedAt,
			authorName: resolveAuthorName(message.author),
			title,
			event: meta.event,
			artist: meta.artist,
			album: meta.album,
			catalog: meta.catalog,
			format: meta.format,
			formatKind: meta.formatKind,
			genre,
			downloadLinks,
			infoLinks,
			attachments,
			notes: cleanedNotesLines.length > 0 ? cleanedNotesLines.join("\n") : null,
		});
	}

	return releases;
}

export async function transformSharing(
	channel: ShareChannel,
	inputArg?: string,
	outputArg?: string,
): Promise<void> {
	const inputPath = resolvePath(inputArg, `dist/${channel}/input.json`);
	const outputPath = resolvePath(outputArg, `dist/${channel}/transformed.json`);
	const inputJson = await readJsonFile<DiscordExportPayload>(inputPath);

	if (!Array.isArray(inputJson.messages)) {
		throw new Error("Invalid input JSON: expected top-level 'messages' array.");
	}

	const { guildId, channelId } = resolveDiscordIds(inputJson, DEFAULT_CHANNEL_IDS[channel]);

	const releases = parseSharingMessages(inputJson.messages as DiscordMessage[]);

	const outputJson: SharingTransformOutputPayload = {
		channel,
		guildId,
		channelId,
		releases,
	};

	await writeJsonFile(outputPath, outputJson);

	let losslessCount = 0;
	let lossyCount = 0;
	let otherCount = 0;
	let totalDlLinks = 0;
	let totalAttachments = 0;

	for (const rel of releases) {
		totalDlLinks += rel.downloadLinks.length;
		totalAttachments += rel.attachments.length;
		if (rel.formatKind === "lossless") losslessCount += 1;
		else if (rel.formatKind === "lossy") lossyCount += 1;
		else otherCount += 1;
	}

	console.log(
		`Wrote ${releases.length} ${channel} releases (${losslessCount} lossless, ${lossyCount} lossy, ${otherCount} other, ${totalDlLinks} download links, ${totalAttachments} image attachments) to ${outputPath}`,
	);
}
