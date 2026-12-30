import type { ShareLayout } from "@/types/sharing";

import { createLocalStoragePreference } from "./use-local-storage-preference";

export const useSharingLayout = createLocalStoragePreference<ShareLayout>({
	storageKey: "dcidxr:sharing-layout",
	defaultValue: "list",
	parse: (value) => (value === "grid" ? "grid" : "list"),
});
