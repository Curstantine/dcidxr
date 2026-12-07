import type { ChannelGroup, DiscordExportPayload, DiscordMention } from "./types.ts";

export const DEFAULT_GUILD_ID = "505438028441845795";

export const DEFAULT_CHANNEL_IDS: Record<ChannelGroup, string> = {
	collections: "701432222187782174",
	missing: "790914061066829824",
	misc: "541811241824288779",
	ost: "542287396943822851",
	upload: "509386004944388097",
	"change-log": "778269331363856424",
};

const CHANNEL_ENV_KEYS: Record<ChannelGroup, string> = {
	collections: "DISCORD_CHANNEL_COLLECTIONS",
	missing: "DISCORD_CHANNEL_MISSING",
	misc: "DISCORD_CHANNEL_MISC",
	ost: "DISCORD_CHANNEL_OST",
	upload: "DISCORD_CHANNEL_UPLOAD",
	"change-log": "DISCORD_CHANNEL_CHANGE_LOG",
};

export function resolveChannelId(group: ChannelGroup, explicitChannelId?: string): string {
	const explicit = explicitChannelId?.trim();
	if (explicit) return explicit;

	const envValue = process.env[CHANNEL_ENV_KEYS[group]]?.trim();
	if (envValue) return envValue;

	return DEFAULT_CHANNEL_IDS[group];
}

export function resolveConfiguredGuildId(): string {
	const envValue = process.env.DISCORD_GUILD_ID?.trim();
	return envValue && envValue.length > 0 ? envValue : DEFAULT_GUILD_ID;
}

export function resolveDiscordIds(
	payload: DiscordExportPayload,
	defaultChannelId: string,
): { guildId: string; channelId: string } {
	const guildId =
		typeof payload.guild?.id === "string" && payload.guild.id.trim().length > 0
			? payload.guild.id.trim()
			: DEFAULT_GUILD_ID;
	const channelId =
		typeof payload.channel?.id === "string" && payload.channel.id.trim().length > 0
			? payload.channel.id.trim()
			: defaultChannelId;

	return { guildId, channelId };
}

const INVISIBLE_CHARS_REGEX = /[\uFEFF\u2068\u2069\u200B]/g;
const CLEARED_SLOT_REGEX = /^(?:\*\*\s*\*\*|\*{1,3}|▬+|-+|_+)$/;
const URL_TOKEN_REGEX =
	/\[([^\]\n]+)\]\((https?:\/\/[^\s<>)]+)\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>]+)/g;

const DOWNLOAD_EXACT_HOSTS = new Set([
	"mega.nz",
	"mega.co.nz",
	"pixeldrain.com",
	"pixeldra.in",
	"mediafire.com",
	"drive.google.com",
	"docs.google.com",
	"gofile.io",
	"we.tl",
	"wetransfer.com",
	"go.wetransfer.com",
	"1drv.ms",
	"dropbox.com",
	"catbox.moe",
	"files.catbox.moe",
	"litter.catbox.moe",
	"krakenfiles.com",
	"terabox.com",
	"1024terabox.com",
	"teraboxapp.com",
	"workupload.com",
	"sendspace.com",
	"zippyshare.com",
	"anonfiles.com",
	"bayfiles.com",
	"buzzheavier.com",
	"file.euph-za.top",
	"xgf.nu",
	"yadi.sk",
	"pan.baidu.com",
	"1fichier.com",
	"rapidgator.net",
	"katfile.com",
	"swisstransfer.com",
	"filebin.net",
	"fromsmash.com",
	"pcloud.link",
	"u.pcloud.link",
	"icedrive.net",
	"koofr.net",
	"cloud.mail.ru",
	"this.stuffandotherstuff.xyz",
]);

const DOWNLOAD_HOST_SUFFIXES = [".sharepoint.com", ".your-storageshare.de", ".workers.dev"];

const INFO_EXACT_HOSTS = new Set([
	"youtube.com",
	"youtu.be",
	"music.youtube.com",
	"soundcloud.com",
	"vgmdb.net",
	"vocadb.net",
	"discogs.com",
	"bandcamp.com",
	"booth.pm",
	"nicovideo.jp",
	"spotify.com",
	"open.spotify.com",
	"music.apple.com",
	"itunes.apple.com",
	"store.steampowered.com",
	"x.com",
	"twitter.com",
	"ototoy.jp",
	"mora.jp",
	"amazon.co.jp",
	"amazon.com",
	"cdjapan.co.jp",
	"melonbooks.co.jp",
	"dlsite.com",
	"thwiki.cc",
	"en.touhouwiki.net",
	"web.archive.org",
	"discord.com",
	"discord.gg",
	"linkco.re",
	"diverse.direct",
	"konamistyle.jp",
	"store.universal-music.co.jp",
	"animategames.jp",
]);

export function stripInvisible(value: string): string {
	return value.replace(INVISIBLE_CHARS_REGEX, "");
}

export function isClearedSlot(value: string): boolean {
	return CLEARED_SLOT_REGEX.test(value.trim());
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPureMentionLine(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.startsWith("@") || /https?:\/\//i.test(trimmed)) {
		return false;
	}

	if (
		/^@(?:Deleted User|unknown user)\b(?:\s*@(?:Deleted User|unknown user)\b)*$/i.test(trimmed)
	) {
		return true;
	}

	const atCount = (trimmed.match(/@/g) ?? []).length;
	if (atCount >= 2) {
		const nonMentionTail = trimmed.replace(/@[^\s@]+/g, "").trim();
		if (nonMentionTail.length <= 20) {
			return true;
		}
	}

	return false;
}

const DEFAULT_MENTION_TOKENS = ["@Deleted User", "@unknown user", "@Unknown"] as const;
const DEFAULT_MENTION_PATTERN = new RegExp(
	`(?<!\\w)(?:${DEFAULT_MENTION_TOKENS.map(escapeRegex).join("|")})(?=$|\\s|@|[,.;:!?\\)\\]*\`~"\\|])`,
	"gi",
);

function buildMentionPattern(mentions: DiscordMention[] | undefined): RegExp {
	if (!Array.isArray(mentions) || mentions.length === 0) {
		return DEFAULT_MENTION_PATTERN;
	}

	const tokenSet = new Set<string>(DEFAULT_MENTION_TOKENS);
	for (const mention of mentions) {
		if (typeof mention.nickname === "string" && mention.nickname.trim().length > 0) {
			tokenSet.add(`@${mention.nickname.trim().replace(/\s+/g, " ")}`);
		}
		if (typeof mention.name === "string" && mention.name.trim().length > 0) {
			tokenSet.add(`@${mention.name.trim().replace(/\s+/g, " ")}`);
		}
	}

	if (tokenSet.size === DEFAULT_MENTION_TOKENS.length) {
		return DEFAULT_MENTION_PATTERN;
	}

	const sortedTokens = [...tokenSet].sort((a, b) => b.length - a.length);
	return new RegExp(
		`(?<!\\w)(?:${sortedTokens.map(escapeRegex).join("|")})(?=$|\\s|@|[,.;:!?\\)\\]*\`~"\\|])`,
		"gi",
	);
}

const RAW_DISCORD_MENTION_REGEX = /<@(?:!|&)?\d+>/g;

export function stripMentionsFromContent(
	content: string,
	mentions: DiscordMention[] | undefined,
): string {
	const strippedRaw = content.replace(RAW_DISCORD_MENTION_REGEX, "");
	const hasAt = strippedRaw.includes("@");
	const mentionPattern = hasAt ? buildMentionPattern(mentions) : null;

	const cleanedLines: string[] = [];

	for (const rawLine of strippedRaw.split(/\r?\n/)) {
		let line = stripInvisible(rawLine).replace(/\s{2,}/g, " ");

		if (line.trim().length === 0) {
			cleanedLines.push("");
			continue;
		}

		if (mentionPattern && line.includes("@")) {
			let prev: string;
			do {
				prev = line;
				line = line.replace(mentionPattern, "");
			} while (line !== prev);
			line = line.replace(/\s{2,}/g, " ");
		}

		line = line.trim();

		if (line.length === 0 || /^[\s,]+$/.test(line) || isPureMentionLine(line)) {
			continue;
		}

		cleanedLines.push(line);
	}

	return cleanedLines.join("\n").trim();
}

function trimBareUrl(rawUrl: string): string {
	let url = rawUrl.trim();
	while (url.length > 0 && /[.,;!?]$/.test(url)) {
		url = url.slice(0, -1);
	}
	while (url.endsWith(")")) {
		const openCount = (url.match(/\(/g) ?? []).length;
		const closeCount = (url.match(/\)/g) ?? []).length;
		if (closeCount > openCount) {
			url = url.slice(0, -1);
		} else {
			break;
		}
	}
	return url;
}

export type ExtractedUrl = {
	url: string;
	label: string | null;
	rawMatch: string;
};

export function extractUrlsWithContext(line: string): ExtractedUrl[] {
	const results: ExtractedUrl[] = [];

	for (const match of line.matchAll(URL_TOKEN_REGEX)) {
		const markdownLabel = match[1]?.trim() || null;
		const rawUrl = match[2] ?? match[3] ?? match[4];
		if (!rawUrl) continue;

		const url = trimBareUrl(rawUrl);
		if (!/^https?:\/\//i.test(url)) continue;

		results.push({
			url,
			label: markdownLabel,
			rawMatch: match[0],
		});
	}

	return results;
}

export function parseUrlParts(url: string): { hostname: string; pathname: string } {
	try {
		const parsed = new URL(url);
		return {
			hostname: parsed.hostname.replace(/^www\./i, "").toLowerCase(),
			pathname: parsed.pathname.toLowerCase(),
		};
	} catch {
		const hostMatch = url.match(/^https?:\/\/(?:www\.)?([^/?#\s]+)/i);
		const pathMatch = url.match(/^https?:\/\/[^/?#\s]+(\/[^?#\s]*)?/i);
		return {
			hostname: (hostMatch?.[1] ?? "").toLowerCase(),
			pathname: (pathMatch?.[1] ?? "/").toLowerCase(),
		};
	}
}

export function getHostname(url: string): string {
	return parseUrlParts(url).hostname;
}

export function isDownloadHost(url: string, parsed = parseUrlParts(url)): boolean {
	const { hostname: host, pathname } = parsed;
	if (!host) return false;

	if (DOWNLOAD_EXACT_HOSTS.has(host)) {
		return true;
	}

	if (DOWNLOAD_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
		return true;
	}

	if (/^(?:disk\.yandex\.[a-z.]+|fileditch\.[a-z.]+)$/i.test(host)) {
		return true;
	}

	if ((host === "vk.com" || host === "vk.ru") && /^\/(?:doc|s\/)/.test(pathname)) {
		return true;
	}

	if (host === "archive.org" && pathname.startsWith("/download/")) {
		return true;
	}

	return false;
}

export function isInfoOnlyHost(url: string, parsed = parseUrlParts(url)): boolean {
	const { hostname: host } = parsed;
	if (!host) return false;

	if (INFO_EXACT_HOSTS.has(host)) {
		return true;
	}

	if (host.endsWith(".bandcamp.com") || host.endsWith(".booth.pm")) {
		return true;
	}

	return false;
}
