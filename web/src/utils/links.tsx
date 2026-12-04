import type { ReactNode } from "react";

const URL_TOKEN_REGEX = /<?(https?:\/\/[^\s<>]+)>?/g;
const DISCORD_MESSAGE_LINK_REGEX = /\/channels\/\d+\/(\d+)\/(\d+)/;
const DISCORD_SNOWFLAKE_REGEX = /^\d+$/;

export const MANUAL_MESSAGE_ID_PREFIX = "manual-";

export function isDiscordMessageId(messageId: string | null | undefined): messageId is string {
	return Boolean(messageId && DISCORD_SNOWFLAKE_REGEX.test(messageId));
}

export function isManualMessageId(messageId: string | null | undefined): boolean {
	return Boolean(messageId && messageId.startsWith(MANUAL_MESSAGE_ID_PREFIX));
}

export function extractUrlHost(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
	} catch {
		return "";
	}
}

export const DISCORD_GUILD_ID = "505438028441845795";

export const DISCORD_CHANNEL_IDS = {
	collections: "701432222187782174",
	missing: "790914061066829824",
	upload: "509386004944388097",
	ost: "542287396943822851",
	misc: "541811241824288779",
	changelog: "778269331363856424",
} as const;

export type DiscordChannelKey = keyof typeof DISCORD_CHANNEL_IDS;

export const DISCORD_CHANNEL_PAGES = {
	[DISCORD_CHANNEL_IDS.collections]: "/",
	[DISCORD_CHANNEL_IDS.missing]: "/missing",
	[DISCORD_CHANNEL_IDS.upload]: "/upload",
	[DISCORD_CHANNEL_IDS.ost]: "/ost",
	[DISCORD_CHANNEL_IDS.misc]: "/misc",
	[DISCORD_CHANNEL_IDS.changelog]: "/changelog",
} as const;

export function buildDiscordMessageLink(channel: DiscordChannelKey, messageId: string): string {
	return `https://discord.com/channels/${DISCORD_GUILD_ID}/${DISCORD_CHANNEL_IDS[channel]}/${messageId}`;
}

export type DiscordChannelPage = (typeof DISCORD_CHANNEL_PAGES)[keyof typeof DISCORD_CHANNEL_PAGES];

export function parseDiscordMessageLink(url: string): {
	channelId: string;
	messageId: string;
	page: DiscordChannelPage | null;
} | null {
	const match = url.match(DISCORD_MESSAGE_LINK_REGEX);
	if (!match) return null;

	const channelId = match[1];
	const messageId = match[2];
	const page =
		channelId in DISCORD_CHANNEL_PAGES
			? DISCORD_CHANNEL_PAGES[channelId as keyof typeof DISCORD_CHANNEL_PAGES]
			: null;

	return { channelId, messageId, page };
}

export function renderTextWithLinks(text: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	let lastIndex = 0;
	let key = 0;

	for (const match of text.matchAll(URL_TOKEN_REGEX)) {
		const matchIndex = match.index ?? 0;
		if (matchIndex > lastIndex) {
			nodes.push(text.slice(lastIndex, matchIndex));
		}

		const url = match[1];
		nodes.push(
			<a
				key={key}
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				className="underline underline-offset-2 hover:text-foreground"
			>
				{url}
			</a>,
		);
		key += 1;
		lastIndex = matchIndex + match[0].length;
	}

	if (lastIndex < text.length) {
		nodes.push(text.slice(lastIndex));
	}

	return nodes;
}
