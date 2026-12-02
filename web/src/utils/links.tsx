import type { ReactNode } from "react";

const URL_TOKEN_REGEX = /<?(https?:\/\/[^\s<>]+)>?/g;
const DISCORD_MESSAGE_LINK_REGEX = /\/channels\/\d+\/(\d+)\/(\d+)/;

export const DISCORD_CHANNEL_PAGES = {
	"701432222187782174": "/",
	"790914061066829824": "/missing",
	"509386004944388097": "/upload",
	"542287396943822851": "/ost",
	"541811241824288779": "/misc",
	"778269331363856424": "/changelog",
} as const;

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
