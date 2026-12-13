const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

export function formatMediumDate(value: Date | string): string {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return DATE_FORMATTER.format(date);
}

export function formatDateDisplay(value: Date | string): { iso: string; label: string } {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		return { iso: "", label: "" };
	}
	return {
		iso: date.toISOString(),
		label: DATE_FORMATTER.format(date),
	};
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

export function toDateTimeLocalValue(value?: Date | string | null): string {
	const date = value ? (value instanceof Date ? value : new Date(value)) : new Date();
	if (Number.isNaN(date.getTime())) return "";

	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function fromDateTimeLocalValue(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return "";
	const date = new Date(trimmed);
	if (Number.isNaN(date.getTime())) return "";
	return date.toISOString();
}
