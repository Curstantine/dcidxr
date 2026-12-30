import { createLocalStoragePreference } from "./use-local-storage-preference";

export const useShowCovers = createLocalStoragePreference<boolean>({
	storageKey: "dcidxr:show-covers",
	defaultValue: true,
	parse: (value) => value !== "false",
});
