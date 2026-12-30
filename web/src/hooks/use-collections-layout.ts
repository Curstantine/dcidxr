import type { CollectionsLayout } from "@/types/circle";

import { createLocalStoragePreference } from "./use-local-storage-preference";

export const useCollectionsLayout = createLocalStoragePreference<CollectionsLayout>({
	storageKey: "dcidxr:collections-layout",
	defaultValue: "tree",
	parse: (value) => (value === "grid" ? "grid" : "tree"),
});
