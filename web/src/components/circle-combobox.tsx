import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { m } from "@/paraglide/messages";

import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxStatus,
} from "@/components/combobox";

import { type CircleOption, circleOptionsQueryOptions } from "@/queries/circle";

type CircleComboboxProps = {
	id?: string;
	name?: string;
	value: CircleOption | null;
	onValueChange: (circle: CircleOption | null) => void;
	onBlur?: () => void;
	placeholder?: string;
	autoFocus?: boolean;
	required?: boolean;
	clearable?: boolean;
	invalid?: boolean;
};

export function CircleCombobox({
	id,
	name,
	value,
	onValueChange,
	onBlur,
	placeholder,
	autoFocus,
	required,
	clearable = false,
	invalid = false,
}: CircleComboboxProps) {
	const [open, setOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [debouncedQuery, debouncer] = useDebouncedValue(searchQuery, { wait: 200 }, (state) => ({
		isPending: state.isPending,
	}));

	const query = useQuery({
		...circleOptionsQueryOptions(debouncedQuery),
		enabled: open,
	});

	const items = query.data?.circles ?? [];
	const isSearching = open && (debouncer.state.isPending || query.isFetching);

	return (
		<Combobox<CircleOption>
			name={name}
			items={items}
			filter={null}
			value={value}
			onValueChange={(next) => {
				onValueChange(next);
				setSearchQuery("");
			}}
			itemToStringLabel={(circle) => circle.name}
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
			required={required}
		>
			<ComboboxInput
				id={id}
				placeholder={placeholder ?? m.combobox_search_circles_placeholder()}
				autoFocus={autoFocus}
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
					{isSearching ? m.combobox_searching_circles() : ""}
				</ComboboxStatus>
				<ComboboxEmpty>
					{query.isError
						? m.combobox_search_circles_error()
						: isSearching
							? m.combobox_searching_circles()
							: m.combobox_no_circles()}
				</ComboboxEmpty>
				<ComboboxList>
					{(circle: CircleOption) => (
						<ComboboxItem key={circle.id} value={circle}>
							{circle.name}
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}
