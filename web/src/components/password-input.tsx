import { type ComponentProps, useState } from "react";

import { m } from "@/paraglide/messages";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/components/input-group";

import { copyToClipboard } from "@/utils/clipboard";

const PASSWORD_CHARSET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";

function generateSecurePassword(length = 16): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let result = "";
	for (const byte of bytes) {
		result += PASSWORD_CHARSET[byte % PASSWORD_CHARSET.length];
	}
	return result;
}

type PasswordInputProps = Omit<ComponentProps<typeof InputGroupInput>, "type" | "onChange"> & {
	value?: string;
	onValueChange?: (value: string) => void;
	allowGenerate?: boolean;
	allowCopy?: boolean;
};

export function PasswordInput({
	value,
	onValueChange,
	allowGenerate = false,
	allowCopy = false,
	...props
}: PasswordInputProps) {
	const [showPassword, setShowPassword] = useState(false);

	const handleGenerate = () => {
		const generated = generateSecurePassword();
		onValueChange?.(generated);
		setShowPassword(true);
	};

	const handleCopy = () => {
		if (!value) return;
		void copyToClipboard(value, m.common_copied_password());
	};

	return (
		<InputGroup>
			<InputGroupInput
				type={showPassword ? "text" : "password"}
				value={value}
				onChange={onValueChange ? (e) => onValueChange(e.target.value) : undefined}
				{...props}
			/>
			<InputGroupAddon align="inline-end">
				{allowGenerate && (
					<InputGroupButton
						type="button"
						size="icon-xs"
						aria-label={m.password_generate()}
						title={m.password_generate()}
						onClick={handleGenerate}
					>
						<span className="iconify lucide--refresh-cw" aria-hidden="true" />
					</InputGroupButton>
				)}
				{allowCopy && (
					<InputGroupButton
						type="button"
						size="icon-xs"
						aria-label={m.password_copy()}
						title={m.password_copy()}
						disabled={!value}
						onClick={handleCopy}
					>
						<span className="iconify lucide--copy" aria-hidden="true" />
					</InputGroupButton>
				)}
				<InputGroupButton
					type="button"
					size="icon-xs"
					aria-pressed={showPassword}
					aria-label={showPassword ? m.password_hide() : m.password_show()}
					onClick={() => setShowPassword((prev) => !prev)}
				>
					{showPassword ? (
						<span className="iconify lucide--eye-off" aria-hidden="true" />
					) : (
						<span className="iconify lucide--eye" aria-hidden="true" />
					)}
				</InputGroupButton>
			</InputGroupAddon>
		</InputGroup>
	);
}
