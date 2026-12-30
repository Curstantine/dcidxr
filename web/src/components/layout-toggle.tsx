import { cn } from "cn";

import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/tooltip";

export type LayoutToggleOption<Value extends string> = {
	readonly value: Value;
	readonly label: string;
	readonly icon: string;
};

export function LayoutToggle<Value extends string>({
	value,
	options,
	ariaLabel,
	onValueChange,
}: {
	value: Value;
	options: readonly LayoutToggleOption<Value>[];
	ariaLabel: string;
	onValueChange: (next: Value) => void;
}) {
	return (
		<ToggleGroup<Value>
			variant="outline"
			value={[value]}
			aria-label={ariaLabel}
			className="shrink-0"
			onValueChange={(nextValues) => {
				const next = nextValues[0];
				if (next && options.some((opt) => opt.value === next)) {
					onValueChange(next);
				}
			}}
		>
			{options.map((opt) => (
				<Tooltip key={opt.value}>
					<TooltipTrigger
						render={
							<ToggleGroupItem
								value={opt.value}
								aria-label={opt.label}
								title={opt.label}
							/>
						}
					>
						<span className={cn("iconify size-3.5", opt.icon)} aria-hidden="true" />
					</TooltipTrigger>
					<TooltipContent>{opt.label}</TooltipContent>
				</Tooltip>
			))}
		</ToggleGroup>
	);
}
