import { type ChangeEvent, type RefObject, useEffect } from "react";

import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/input-group";
import { Kbd } from "@/components/kbd";

import { useSearchShortcut } from "@/hooks/use-search-shortcut";

type SearchInputProps = {
	id: string;
	label: string;
	inputRef: RefObject<HTMLInputElement | null>;
	placeholder: string;
	defaultValue?: string;
	onChange?: (value: string) => void;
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

	useEffect(() => {
		const el = inputRef.current;
		const nextValue = defaultValue ?? "";
		if (el && el.value !== nextValue) {
			el.value = nextValue;
		}
	}, [defaultValue, inputRef]);

	return (
		<>
			<label htmlFor={id} className="sr-only">
				{label}
			</label>
			<InputGroup className={className}>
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
					onChange={
						onChange
							? (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)
							: undefined
					}
					className="appearance-none"
				/>
				<InputGroupAddon align="inline-start">
					<span className="iconify lucide--search" aria-hidden="true" />
				</InputGroupAddon>
				<InputGroupAddon align="inline-end" className="hidden sm:flex">
					<Kbd>ctrl</Kbd>
					<Kbd>k</Kbd>
				</InputGroupAddon>
			</InputGroup>
		</>
	);
}
