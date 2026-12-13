import { cn } from "cn";

import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";

import type { SelectOption } from "@/utils/grammar";

type FilterSelectProps<T extends string> = {
	name: string;
	items: readonly SelectOption<T>[];
	value: T;
	onValueChange: (value: T) => void;
	ariaLabel: string;
	placeholder: string;
	triggerClassName?: string;
};

export function FilterSelect<T extends string>({
	name,
	items,
	value,
	onValueChange,
	ariaLabel,
	placeholder,
	triggerClassName,
}: FilterSelectProps<T>) {
	return (
		<Select<T>
			name={name}
			items={items}
			value={value}
			onValueChange={(v) => {
				if (v !== null) onValueChange(v);
			}}
		>
			<SelectTrigger className={cn("w-full", triggerClassName)} aria-label={ariaLabel}>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} className="min-w-0">
				<SelectGroup>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}
