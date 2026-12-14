import type { SharedDownloadLink } from "db/schema";

import type { ShareLinkStatus } from "@/types/sharing";
import type { ReactNode } from "react";

const URL_TOKEN_REGEX = /<?(https?:\/\/[^\s<>]+)>?/g;

export const MANUAL_MESSAGE_ID_PREFIX = "manual-";

export function deriveReleaseLinkStatus(links: readonly SharedDownloadLink[]): ShareLinkStatus {
	if (links.length === 0) return "unchecked";

	let aliveCount = 0;
	let deadCount = 0;
	let unknownCount = 0;

	for (const link of links) {
		if (link.status === "alive") aliveCount += 1;
		else if (link.status === "dead") deadCount += 1;
		else if (link.status === "unknown") unknownCount += 1;
	}

	if (aliveCount > 0 && deadCount === 0) return "alive";
	if (aliveCount > 0 && deadCount > 0) return "partial";
	if (deadCount === links.length) return "dead";
	if (deadCount > 0 || unknownCount > 0) return "unknown";
	return "unchecked";
}

export function isHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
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
