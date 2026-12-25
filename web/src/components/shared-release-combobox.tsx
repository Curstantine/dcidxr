import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { m } from "@/paraglide/messages";

import { Badge } from "@/components/badge";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxStatus,
} from "@/components/combobox";
import { FilterSelect } from "@/components/filter-select";
import { formatReleaseDisplayTitle } from "@/components/sharing/release-card-parts";

import { type SharedReleaseOption, sharedReleaseOptionsQueryOptions } from "@/queries/sharing";

import { getShareChannelTag, getShareChannelFilterItems } from "@/utils/grammar";

import type { SubmissionChannelFilter } from "@/types/submissions";

type SharedReleaseComboboxProps = {
	id?: string;
	name?: string;
	value: SharedReleaseOption | null;
	onValueChange: (release: SharedReleaseOption | null) => void;
	onBlur?: () => void;
	placeholder?: string;
	clearable?: boolean;
	invalid?: boolean;
};

export function SharedReleaseCombobox({
	id,
	name,
	value,
	onValueChange,
	onBlur,
	placeholder,
	clearable = true,
	invalid = false,
}: SharedReleaseComboboxProps) {
	const [open, setOpen] = useState(false);
	const [channelFilter, setChannelFilter] = useState<SubmissionChannelFilter>("all");
	const [searchQuery, setSearchQuery] = useState("");
	const [debouncedQuery, debouncer] = useDebouncedValue(searchQuery, { wait: 200 }, (state) => ({
		isPending: state.isPending,
	}));

	const query = useQuery({
		...sharedReleaseOptionsQueryOptions(debouncedQuery, channelFilter),
		enabled: open,
	});

	const items = query.data?.releases ?? [];
	const isSearching = open && (debouncer.state.isPending || query.isFetching);

	return (
		<div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[10.5rem_1fr]">
			<FilterSelect<SubmissionChannelFilter>
				name={`${name ?? "release"}-channel-filter`}
				items={getShareChannelFilterItems()}
				value={channelFilter}
				ariaLabel={m.combobox_filter_release_channel_aria()}
				placeholder={m.common_channel()}
				onValueChange={(next) => setChannelFilter(next)}
			/>

			<Combobox<SharedReleaseOption>
				name={name}
				items={items}
				filter={null}
				value={value}
				onValueChange={(next) => {
					onValueChange(next);
					setSearchQuery("");
				}}
				itemToStringLabel={(release) => {
					const title = formatReleaseDisplayTitle(release);
					return `${getShareChannelTag(release.channel)} — ${release.catalog ? `[${release.catalog}] ` : ""}${title}`;
				}}
				isItemEqualToValue={(a, b) => a.id === b.id}
				open={open}
				onOpenChange={(nextOpen) => {
					setOpen(nextOpen);
					if (!nextOpen) {
						setSearchQuery("");
						onBlur?.();
					}
				}}
				onInputValueChange={(nextInput, details) => {
					if (details.reason === "input-change") {
						setSearchQuery(nextInput);
					} else if (
						details.reason === "clear-press" ||
						details.reason === "input-clear" ||
						details.reason === "item-press"
					) {
						setSearchQuery("");
					}
				}}
				autoHighlight
			>
				<ComboboxInput
					id={id}
					placeholder={placeholder ?? m.combobox_search_releases_placeholder()}
					autoCorrect="off"
					autoCapitalize="none"
					spellCheck={false}
					aria-invalid={invalid || undefined}
					showClear={clearable}
					isLoading={isSearching}
					onBlur={() => {
						if (!open) onBlur?.();
					}}
				/>
				<ComboboxContent>
					<ComboboxStatus className="sr-only">
						{isSearching ? m.combobox_searching_releases() : ""}
					</ComboboxStatus>
					<ComboboxEmpty>
						{query.isError
							? m.combobox_search_releases_error()
							: isSearching
								? m.combobox_searching_releases()
								: m.combobox_no_releases()}
					</ComboboxEmpty>
					<ComboboxList>
						{(release: SharedReleaseOption) => {
							const displayTitle = formatReleaseDisplayTitle(release);
							return (
								<ComboboxItem key={release.id} value={release}>
									<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
										<Badge variant="outline" className="shrink-0 font-mono">
											{getShareChannelTag(release.channel)}
										</Badge>
										<span className="truncate font-medium">
											{release.catalog && (
												<span className="text-muted-foreground">
													[{release.catalog}]{" "}
												</span>
											)}
											{displayTitle}
										</span>
										{release.event && (
											<span className="text-xs text-muted-foreground">
												({release.event})
											</span>
										)}
									</div>
								</ComboboxItem>
							);
						}}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
		</div>
	);
}
