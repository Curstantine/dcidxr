import { useEffect, useId } from "react";

type CoverToggleProps = {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
};

export function CoverToggle({ checked, onCheckedChange }: CoverToggleProps) {
	const id = useId();

	useEffect(() => {
		if (typeof HTMLInputElement !== "undefined" && !("switch" in HTMLInputElement.prototype)) {
			void import("input-switch-polyfill");
		}
	}, []);

	const switchAttr = { switch: "" } as Record<string, string>;

	return (
		<label
			htmlFor={id}
			className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none hover:text-foreground"
		>
			<span>Show covers</span>
			<input
				id={id}
				type="checkbox"
				checked={checked}
				onChange={(event) => onCheckedChange(event.currentTarget.checked)}
				{...switchAttr}
			/>
		</label>
	);
}
