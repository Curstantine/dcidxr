const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

export function formatMediumDate(value: Date | string): string {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return DATE_FORMATTER.format(date);
}

export function formatPostedDate(value: Date | string): { iso: string; label: string } {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		return { iso: "", label: "" };
	}
	return {
		iso: date.toISOString(),
		label: DATE_FORMATTER.format(date),
	};
}
