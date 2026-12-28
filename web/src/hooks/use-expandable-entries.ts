import { useState } from "react";

export function useExpandableEntries<TId extends number | string>(
	defaultExpanded: boolean,
	resetKey?: string,
) {
	const [prevResetKey, setPrevResetKey] = useState(resetKey);
	const [prevDefaultExpanded, setPrevDefaultExpanded] = useState(defaultExpanded);
	const [toggledIds, setToggledIds] = useState<Set<TId>>(() => new Set());

	if (prevResetKey !== resetKey || prevDefaultExpanded !== defaultExpanded) {
		setPrevResetKey(resetKey);
		setPrevDefaultExpanded(defaultExpanded);
		setToggledIds(new Set());
	}

	const isExpanded = (id: TId) => (defaultExpanded ? !toggledIds.has(id) : toggledIds.has(id));

	const toggle = (id: TId) => {
		setToggledIds((current) => {
			const next = new Set(current);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	};

	return { isExpanded, toggle };
}
