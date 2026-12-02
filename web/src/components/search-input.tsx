import { LucideSearch } from "lucide-react";

import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/input-group";
import { Kbd } from "@/components/kbd";

import { cn } from "@/utils/index";

import type { ChangeEvent, RefObject } from "react";

import { useSearchShortcut } from "@/hooks/use-search-shortcut";

type SearchInputProps = {
	id: string;
	label: string;
	inputRef: RefObject<HTMLInputElement | null>;
	placeholder: string;
	defaultValue?: string;
	onChange: (value: string) => void;
	className?: string;
};

export function SearchInput({
	id,
	label,
	inputRef,
	placeholder,
	defaultValue,
	onChange,
	className,
}: SearchInputProps) {
	useSearchShortcut(inputRef);

	return (
		<>
			<label htmlFor={id} className="sr-only">
				{label}
			</label>
			<InputGroup className={cn("order-3 col-span-full sm:order-2 sm:col-span-1", className)}>
				<InputGroupInput
					id={id}
					ref={inputRef}
					type="search"
					name="search"
					placeholder={placeholder}
					defaultValue={defaultValue}
					autoCorrect="off"
					autoCapitalize="none"
					spellCheck={false}
					enterKeyHint="search"
					onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
					className="appearance-none"
				/>
				<InputGroupAddon align="inline-start">
					<LucideSearch aria-hidden="true" />
				</InputGroupAddon>
				<InputGroupAddon align="inline-end" className="hidden sm:flex">
					<Kbd>ctrl</Kbd>
					<Kbd>k</Kbd>
				</InputGroupAddon>
			</InputGroup>
		</>
	);
}
