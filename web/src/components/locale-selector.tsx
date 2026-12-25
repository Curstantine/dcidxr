import { m } from "@/paraglide/messages";
import { getLocale, setLocale } from "@/paraglide/runtime";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/select";

import { isLocaleValue, LOCALE_ITEMS } from "@/utils/locale";

export function LocaleSelector({ side = "top" }: { side?: "top" | "bottom" }) {
	const locale = getLocale();

	return (
		<Select
			value={locale}
			items={LOCALE_ITEMS}
			onValueChange={(value) => {
				if (!isLocaleValue(value) || value === locale) return;
				void setLocale(value);
			}}
		>
			<SelectTrigger size="sm" aria-label={m.locale_selector_label()} className="gap-1.5">
				<span
					className="iconify size-3.5 text-muted-foreground lucide--languages"
					aria-hidden="true"
				/>
				<SelectValue />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} side={side}>
				{LOCALE_ITEMS.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
