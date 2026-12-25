import { m } from "@/paraglide/messages";

import { FilterSelect } from "@/components/filter-select";

import { getSortItems, getSortItemsWithRelevance } from "@/utils/grammar";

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
			items={showRelevance ? getSortItemsWithRelevance() : getSortItems()}
			value={value}
			ariaLabel={m.common_sort_by()}
			placeholder={m.common_sort()}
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
