import { useSyncExternalStore } from "react";

import { m } from "@/paraglide/messages";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/select";

import { applyTheme, isTheme, readStoredTheme, THEMES, type Theme } from "@/utils/theme";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function ThemeSelector() {
	const theme = useSyncExternalStore<Theme>(subscribe, readStoredTheme, () => "default");
	const items = THEMES.map((t) => ({
		value: t.value,
		label: t.value === "default" ? m.theme_default() : t.label,
	}));

	return (
		<Select
			value={theme}
			items={items}
			onValueChange={(value) => {
				if (!isTheme(value)) return;
				applyTheme(value);
				listeners.forEach((l) => l());
			}}
		>
			<SelectTrigger size="sm" aria-label={m.theme_selector_label()} className="gap-1.5">
				<span
					className="iconify size-3.5 text-muted-foreground lucide--palette"
					aria-hidden="true"
				/>
				<SelectValue />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} side="top">
				{items.map((t) => (
					<SelectItem key={t.value} value={t.value}>
						{t.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
