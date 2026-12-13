import { FilterSelect } from "@/components/filter-select";

import { SORT_ITEMS, SORT_ITEMS_WITH_RELEVANCE } from "@/utils/grammar";

import { DEFAULT_SORT, type EffectiveSortOption, type SortOption } from "@/types/sort";

type SortSelectProps = {
	value: EffectiveSortOption;
	showRelevance?: boolean;
	onValueChange: (value: SortOption | undefined) => void;
	triggerClassName?: string;
};

export function SortSelect({
	value,
	showRelevance = false,
	onValueChange,
	triggerClassName,
}: SortSelectProps) {
	return (
		<FilterSelect<EffectiveSortOption>
			name="sort"
			items={showRelevance ? SORT_ITEMS_WITH_RELEVANCE : SORT_ITEMS}
			value={value}
			ariaLabel="Sort by"
			placeholder="Sort"
			triggerClassName={triggerClassName}
			onValueChange={(next) => {
				if (next === "relevance") {
					onValueChange(undefined);
				} else if (!showRelevance && next === DEFAULT_SORT) {
					onValueChange(undefined);
				} else {
					onValueChange(next);
				}
			}}
		/>
	);
}
