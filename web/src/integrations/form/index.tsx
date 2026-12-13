import { createFormHook, createFormHookContexts, useStore } from "@tanstack/react-form";
import { useId, type ComponentProps } from "react";

import { Button } from "@/components/button";
import { CircleCombobox } from "@/components/circle-combobox";
import { Field, FieldDescription, FieldLabel } from "@/components/field";
import { Input } from "@/components/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/select";
import { Textarea } from "@/components/textarea";

import type { CircleOption } from "@/queries/circle";

import type { SelectOption } from "@/utils/grammar";

export const { fieldContext, formContext, useFieldContext, useFormContext } =
	createFormHookContexts();

export function getFieldErrorMessage(errors: readonly unknown[]): string | undefined {
	for (const err of errors) {
		if (typeof err === "string" && err.trim().length > 0) {
			return err;
		}
		if (
			typeof err === "object" &&
			err !== null &&
			"message" in err &&
			typeof (err as { message?: unknown }).message === "string"
		) {
			const msg = (err as { message: string }).message.trim();
			if (msg.length > 0) return msg;
		}
	}
	return undefined;
}

export function shouldShowFieldError(
	isBlurred: boolean,
	submissionAttempts: number,
	isValid: boolean,
): boolean {
	return (isBlurred || submissionAttempts > 0) && !isValid;
}

export function FormFieldError({ errors, show }: { errors: readonly unknown[]; show: boolean }) {
	if (!show) return null;
	const message = getFieldErrorMessage(errors);
	if (!message) return null;

	return (
		<p role="alert" data-slot="field-error" className="text-xs font-normal text-destructive">
			{message}
		</p>
	);
}

function useFormFieldState<T>() {
	const id = useId();
	const field = useFieldContext<T>();
	const submissionAttempts = useStore(field.form.store, (state) => state.submissionAttempts);
	const showError = shouldShowFieldError(
		field.state.meta.isBlurred,
		submissionAttempts,
		field.state.meta.isValid,
	);
	return { id, field, showError };
}

type TextFieldProps = {
	label: string;
	srOnlyLabel?: boolean;
	description?: string;
	placeholder?: string;
	type?: ComponentProps<typeof Input>["type"];
	inputMode?: ComponentProps<typeof Input>["inputMode"];
	autoFocus?: boolean;
	required?: boolean;
	autoCorrect?: ComponentProps<typeof Input>["autoCorrect"];
	autoCapitalize?: ComponentProps<typeof Input>["autoCapitalize"];
	spellCheck?: boolean;
	enterKeyHint?: ComponentProps<typeof Input>["enterKeyHint"];
};

function TextField({
	label,
	srOnlyLabel = false,
	description,
	placeholder,
	type = "text",
	inputMode,
	autoFocus,
	required,
	autoCorrect,
	autoCapitalize,
	spellCheck,
	enterKeyHint,
}: TextFieldProps) {
	const { id, field, showError } = useFormFieldState<string>();

	return (
		<Field data-invalid={showError || undefined}>
			<FieldLabel htmlFor={id} className={srOnlyLabel ? "sr-only" : undefined}>
				{label}
			</FieldLabel>
			<Input
				id={id}
				name={field.name}
				type={type}
				value={field.state.value}
				onBlur={field.handleBlur}
				onChange={(e) => field.handleChange(e.target.value)}
				placeholder={placeholder}
				inputMode={inputMode}
				autoFocus={autoFocus}
				required={required}
				autoCorrect={autoCorrect}
				autoCapitalize={autoCapitalize}
				spellCheck={spellCheck}
				enterKeyHint={enterKeyHint}
				aria-invalid={showError || undefined}
			/>
			{description && <FieldDescription>{description}</FieldDescription>}
			<FormFieldError errors={field.state.meta.errors} show={showError} />
		</Field>
	);
}

type TextareaFieldProps = {
	label: string;
	description?: string;
	placeholder?: string;
	rows?: number;
	required?: boolean;
	autoCorrect?: ComponentProps<typeof Textarea>["autoCorrect"];
	autoCapitalize?: ComponentProps<typeof Textarea>["autoCapitalize"];
	spellCheck?: boolean;
};

function TextareaField({
	label,
	description,
	placeholder,
	rows = 3,
	required,
	autoCorrect,
	autoCapitalize,
	spellCheck,
}: TextareaFieldProps) {
	const { id, field, showError } = useFormFieldState<string>();

	return (
		<Field data-invalid={showError || undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Textarea
				id={id}
				name={field.name}
				value={field.state.value}
				onBlur={field.handleBlur}
				onChange={(e) => field.handleChange(e.target.value)}
				placeholder={placeholder}
				rows={rows}
				required={required}
				autoCorrect={autoCorrect}
				autoCapitalize={autoCapitalize}
				spellCheck={spellCheck}
				aria-invalid={showError || undefined}
			/>
			{description && <FieldDescription>{description}</FieldDescription>}
			<FormFieldError errors={field.state.meta.errors} show={showError} />
		</Field>
	);
}

type SelectFieldProps = {
	label: string;
	srOnlyLabel?: boolean;
	items: readonly SelectOption<string>[];
	placeholder?: string;
	description?: string;
};

function SelectField({
	label,
	srOnlyLabel = false,
	items,
	placeholder,
	description,
}: SelectFieldProps) {
	const { id, field, showError } = useFormFieldState<string>();

	return (
		<Field data-invalid={showError || undefined}>
			<FieldLabel htmlFor={id} className={srOnlyLabel ? "sr-only" : undefined}>
				{label}
			</FieldLabel>
			<Select<string>
				name={field.name}
				items={items}
				value={field.state.value}
				onValueChange={(value) => {
					if (value !== null) {
						field.handleChange(value);
						field.handleBlur();
					}
				}}
			>
				<SelectTrigger id={id} className="w-full" aria-invalid={showError || undefined}>
					<SelectValue placeholder={placeholder} />
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false}>
					<SelectGroup>
						{items.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			{description && <FieldDescription>{description}</FieldDescription>}
			<FormFieldError errors={field.state.meta.errors} show={showError} />
		</Field>
	);
}

type CircleComboboxFieldProps = {
	label: string;
	description?: string;
	placeholder?: string;
	autoFocus?: boolean;
	required?: boolean;
	clearable?: boolean;
};

function CircleComboboxField({
	label,
	description,
	placeholder,
	autoFocus,
	required,
	clearable,
}: CircleComboboxFieldProps) {
	const { id, field, showError } = useFormFieldState<CircleOption | null>();

	return (
		<Field data-invalid={showError || undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<CircleCombobox
				id={id}
				name={field.name}
				value={field.state.value}
				onValueChange={(next) => field.handleChange(next)}
				onBlur={field.handleBlur}
				placeholder={placeholder}
				autoFocus={autoFocus}
				required={required}
				clearable={clearable}
				invalid={showError}
			/>
			{description && <FieldDescription>{description}</FieldDescription>}
			<FormFieldError errors={field.state.meta.errors} show={showError} />
		</Field>
	);
}

function SubmitButton({
	label,
	pendingLabel,
	isPending = false,
}: {
	label: string;
	pendingLabel: string;
	isPending?: boolean;
}) {
	const form = useFormContext();

	return (
		<form.Subscribe selector={(state) => state.isSubmitting}>
			{(isSubmitting) => {
				const busy = isSubmitting || isPending;
				return (
					<Button type="submit" disabled={busy}>
						{busy ? pendingLabel : label}
					</Button>
				);
			}}
		</form.Subscribe>
	);
}

export const { useAppForm } = createFormHook({
	fieldContext,
	formContext,
	fieldComponents: {
		TextField,
		TextareaField,
		SelectField,
		CircleComboboxField,
	},
	formComponents: {
		SubmitButton,
	},
});
