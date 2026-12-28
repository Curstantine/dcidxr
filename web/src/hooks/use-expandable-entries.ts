import { useState } from "react";

export function useExpandableEntries<TId extends number | string>(defaultExpanded: boolean) {
	const [expandedIds, setExpandedIds] = useState<Set<TId>>(new Set());
	const [collapsedIds, setCollapsedIds] = useState<Set<TId>>(new Set());

	const isExpanded = (id: TId) => (defaultExpanded ? !collapsedIds.has(id) : expandedIds.has(id));

	const toggle = (id: TId) => {
		const setCurrent = defaultExpanded ? setCollapsedIds : setExpandedIds;

		setCurrent((current) => {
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
