import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { useRouter } from "@tanstack/react-router";
import { type SubmitEvent, useRef } from "react";

type SearchRoutePath =
	| "/"
	| "/missing"
	| "/changelog"
	| "/misc"
	| "/ost"
	| "/upload"
	| "/requests"
	| "/users";

export function useSearchNavigation<TSearch extends { search?: string }>({
	to,
	debouncerKey,
	currentSearch,
}: {
	to: SearchRoutePath;
	debouncerKey: string;
	currentSearch: TSearch;
}) {
	const router = useRouter();
	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to,
				search: {
					...currentSearch,
					search: searchValue.trim() || undefined,
				},
			} as never),
		{ wait: 350, key: debouncerKey },
	);

	const navigateWithSearch = (overrides?: Partial<TSearch>) => {
		queueSearchPreload.cancel();
		const hasSearchOverride = overrides !== undefined && "search" in overrides;
		const nextSearch = hasSearchOverride
			? overrides.search?.trim() || undefined
			: inputRef.current?.value.trim() || undefined;
		router.navigate({
			to,
			search: {
				...currentSearch,
				...overrides,
				search: nextSearch,
			},
		} as never);
	};

	const handleSubmit = (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		navigateWithSearch();
	};

	return {
		inputRef,
		queueSearchPreload,
		navigateWithSearch,
		handleSubmit,
	};
}
