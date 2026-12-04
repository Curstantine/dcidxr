import { useAsyncDebouncer } from "@tanstack/react-pacer";
import { useRouter } from "@tanstack/react-router";
import { type SubmitEvent, useRef } from "react";

type SearchRoutePath = "/" | "/missing" | "/changelog" | "/misc" | "/ost" | "/upload" | "/users";

export function useSearchNavigation({
	to,
	debouncerKey,
	buildPreloadSearch,
	buildNavigateSearch,
}: {
	to: SearchRoutePath;
	debouncerKey: string;
	buildPreloadSearch: (searchValue: string) => Record<string, unknown>;
	buildNavigateSearch: (searchValue: string | undefined) => Record<string, unknown>;
}) {
	const router = useRouter();
	const inputRef = useRef<HTMLInputElement>(null);

	const queueSearchPreload = useAsyncDebouncer(
		(searchValue: string) =>
			router.preloadRoute({
				to,
				search: buildPreloadSearch(searchValue),
			} as never),
		{ wait: 350, key: debouncerKey },
	);

	const navigateWithSearch = (
		searchValue: string | undefined,
		overrideParams?: Record<string, unknown>,
	) => {
		queueSearchPreload.cancel();
		router.navigate({
			to,
			search: overrideParams ?? buildNavigateSearch(searchValue),
		} as never);
	};

	const handleSubmit = (e: SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		navigateWithSearch(inputRef.current?.value);
	};

	return {
		inputRef,
		queueSearchPreload,
		navigateWithSearch,
		handleSubmit,
	};
}
