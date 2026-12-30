import { defineConfig } from "@inlang/paraglide-js";

export default defineConfig({
	outdir: "./src/paraglide",
	emitTsDeclarations: true,
	cookieName: "dcidxr_locale",
	strategy: ["cookie", "preferredLanguage", "baseLocale"],
});
