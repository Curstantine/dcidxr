import type { ReactNode } from "react";

const URL_TOKEN_REGEX = /<?(https?:\/\/[^\s<>]+)>?/g;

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
