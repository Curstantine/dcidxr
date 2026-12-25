import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { cn } from "cn";

import { m } from "@/paraglide/messages";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/components/input-group";

const Combobox = ComboboxPrimitive.Root;

function ComboboxInput({
	className,
	showTrigger = true,
	showClear = false,
	isLoading = false,
	...props
}: Omit<ComboboxPrimitive.Input.Props, "className"> & {
	className?: string;
	showTrigger?: boolean;
	showClear?: boolean;
	isLoading?: boolean;
}) {
	return (
		<ComboboxPrimitive.InputGroup render={<InputGroup className={className} />}>
			<ComboboxPrimitive.Input render={<InputGroupInput />} {...props} />
			<InputGroupAddon align="inline-end">
				{isLoading && (
					<span
						aria-hidden="true"
						className="iconify size-3.5 animate-spin text-muted-foreground lucide--loader-2"
					/>
				)}
				{showClear && (
					<ComboboxPrimitive.Clear
						render={
							<InputGroupButton
								variant="ghost"
								size="icon-xs"
								aria-label={m.common_clear_selection()}
							/>
						}
					>
						<span aria-hidden="true" className="iconify size-3.5 lucide--x" />
					</ComboboxPrimitive.Clear>
				)}
				{showTrigger && (
					<ComboboxPrimitive.Trigger
						render={
							<InputGroupButton
								variant="ghost"
								size="icon-xs"
								aria-label={m.common_toggle_options()}
							/>
						}
					>
						<span
							aria-hidden="true"
							className="iconify size-4 text-muted-foreground lucide--chevron-down"
						/>
					</ComboboxPrimitive.Trigger>
				)}
			</InputGroupAddon>
		</ComboboxPrimitive.InputGroup>
	);
}

function ComboboxContent({
	className,
	children,
	side = "bottom",
	sideOffset = 4,
	align = "start",
	alignOffset = 0,
	...props
}: ComboboxPrimitive.Popup.Props &
	Pick<ComboboxPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
	return (
		<ComboboxPrimitive.Portal>
			<ComboboxPrimitive.Positioner
				side={side}
				sideOffset={sideOffset}
				align={align}
				alignOffset={alignOffset}
				className="isolate z-50"
			>
				<ComboboxPrimitive.Popup
					data-slot="combobox-content"
					className={cn(
						"relative isolate z-50 w-(--anchor-width) min-w-36 origin-(--transform-origin) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
						className,
					)}
					{...props}
				>
					{children}
				</ComboboxPrimitive.Popup>
			</ComboboxPrimitive.Positioner>
		</ComboboxPrimitive.Portal>
	);
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
	return (
		<ComboboxPrimitive.List
			data-slot="combobox-list"
			className={cn(
				"max-h-[min(15rem,var(--available-height))] scroll-py-1 overflow-y-auto",
				className,
			)}
			{...props}
		/>
	);
}

function ComboboxItem({ className, children, ...props }: ComboboxPrimitive.Item.Props) {
	return (
		<ComboboxPrimitive.Item
			data-slot="combobox-item"
			className={cn(
				"relative flex w-full cursor-default items-center gap-2 rounded-sm py-2 pr-8 pl-2 text-xs outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_:is(svg,.iconify)]:pointer-events-none [&_:is(svg,.iconify)]:shrink-0 [&_:is(svg,.iconify):not([class*='size-'])]:size-4",
				className,
			)}
			{...props}
		>
			<span className="flex flex-1 truncate">{children}</span>
			<ComboboxPrimitive.ItemIndicator
				render={
					<span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
				}
			>
				<span aria-hidden="true" className="pointer-events-none iconify lucide--check" />
			</ComboboxPrimitive.ItemIndicator>
		</ComboboxPrimitive.Item>
	);
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
	return (
		<ComboboxPrimitive.Empty
			data-slot="combobox-empty"
			className={cn(
				"text-center text-xs text-muted-foreground not-empty:px-2 not-empty:py-3",
				className,
			)}
			{...props}
		/>
	);
}

function ComboboxStatus({ className, ...props }: ComboboxPrimitive.Status.Props) {
	return (
		<ComboboxPrimitive.Status
			data-slot="combobox-status"
			className={cn("text-xs text-muted-foreground", className)}
			{...props}
		/>
	);
}

export {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxStatus,
};
