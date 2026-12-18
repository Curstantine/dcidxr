import { useSyncExternalStore } from "react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/select";

import { applyTheme, isTheme, readStoredTheme, THEMES, type Theme } from "@/utils/theme";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function ThemeSelector() {
	const theme = useSyncExternalStore<Theme>(subscribe, readStoredTheme, () => "default");

	return (
		<Select
			value={theme}
			items={THEMES}
			onValueChange={(value) => {
				if (!isTheme(value)) return;
				applyTheme(value);
				listeners.forEach((l) => l());
			}}
		>
			<SelectTrigger size="sm" aria-label="Theme">
				<SelectValue />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} side="top">
				{THEMES.map((t) => (
					<SelectItem key={t.value} value={t.value}>
						{t.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
