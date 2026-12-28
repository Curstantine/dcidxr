import { useSyncExternalStore } from "react";

import { m } from "@/paraglide/messages";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/select";

import {
	applyFont,
	FONTS,
	type FontPreference,
	isFontPreference,
	readStoredFont,
} from "@/utils/font";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function FontSelector() {
	const font = useSyncExternalStore<FontPreference>(subscribe, readStoredFont, () => "default");
	const items = FONTS.map((f) => ({
		value: f.value,
		label:
			f.value === "default"
				? m.font_default()
				: f.value === "system"
					? m.font_system()
					: f.label,
	}));

	return (
		<Select
			value={font}
			items={items}
			onValueChange={(value) => {
				if (!isFontPreference(value)) return;
				applyFont(value);
				listeners.forEach((l) => l());
			}}
		>
			<SelectTrigger size="sm" aria-label={m.font_selector_label()} className="gap-1.5">
				<span
					className="iconify size-3.5 text-muted-foreground lucide--type"
					aria-hidden="true"
				/>
				<SelectValue />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} side="top">
				{items.map((f) => (
					<SelectItem key={f.value} value={f.value}>
						{f.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
