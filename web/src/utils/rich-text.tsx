import { Fragment, type ReactNode } from "react";

type TagRenderer = (children: ReactNode) => ReactNode;

/**
 * Safely renders translated strings containing lightweight inline tags such as
 * `<strong>...</strong>`, `<code>...</code>`, or `<link>...</link>` without
 * using `dangerouslySetInnerHTML`.
 */
export function renderRichMessage(
	template: string,
	tags: Record<string, TagRenderer>,
): ReactNode[] {
	const parts: ReactNode[] = [];
	const pattern = /<([a-zA-Z0-9_-]+)>([\s\S]*?)<\/\1>/g;
	let lastIndex = 0;
	let key = 0;

	for (const match of template.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (index > lastIndex) {
			parts.push(template.slice(lastIndex, index));
		}

		const tagName = match[1];
		const inner = match[2];
		const renderer = tags[tagName];

		if (renderer) {
			parts.push(<Fragment key={key++}>{renderer(renderRichMessage(inner, tags))}</Fragment>);
		} else {
			parts.push(match[0]);
		}

		lastIndex = index + match[0].length;
	}

	if (lastIndex < template.length) {
		parts.push(template.slice(lastIndex));
	}

	return parts;
}
