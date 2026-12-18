import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "dcidxr-web",
		entrypoint: "@tanstack/react-start/server-entry",
		compatibilityDate: "2026-11-30",
		placement: {
			region: "aws:us-east-1",
		},
		observability: {
			enabled: true,
		},
		env: {
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? "http://localhost:3000" : "https://corrupt.zip",
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			DISCORD_ID: bindings.text("1578158888220491857"),
			DISCORD_SECRET: bindings.secret(),
			DISCORD_GUILD_ID: bindings.text("505438028441845795"),
			DISCORD_ROLE_IDS: bindings.text("1191655347929219163;526921022818222090"),
			R2_PUBLIC_URL: bindings.text("https://assets.corrupt.zip"),
			GITHUB_DISPATCH_TOKEN: bindings.secret(),
			GITHUB_REPO: bindings.text("Curstantine/dcidxr"),
			GITHUB_CRAWL_WORKFLOW: bindings.text("crawl-collections.yml"),
			GITHUB_LINK_CHECK_WORKFLOW: bindings.text("check-links.yml"),
			GITHUB_CRAWL_REF: bindings.text("master"),
			HYPERDRIVE_CACHE_DISABLED: bindings.hyperdrive({
				id: "0c0b9ca73e0d4beb9fbd78f46b61f4f5",
			}),
			ASSETS: bindings.r2({
				name: "dcidxr-assets",
				dev: { remote: true },
			}),
			IMAGES: bindings.images({
				dev: { remote: true },
			}),
		},
	},
}));
