import { bindings, defineConfig, triggers } from "cf/config";

import type { NotificationQueueMessage } from "./src/notifications/types";

export default defineConfig(({ mode }) => ({
	accountId: "eaca16bc040401ca93de6cdcfeca217f",
	worker: {
		name: "dcidxr-web",
		entrypoint: "./src/server.ts",
		compatibilityDate: "2026-11-30",
		placement: {
			region: "aws:us-east-1",
		},
		observability: {
			enabled: true,
		},
		triggers: [
			triggers.queue({
				name: "dcidxr-notifications",
				maxBatchSize: 2,
				maxBatchTimeout: 5,
				maxRetries: 3,
				retryDelay: 60,
			}),
		],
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
			GITHUB_SYNC_WORKFLOW: bindings.text("sync-pending.yml"),
			GITHUB_SYNC_REF: bindings.text("master"),
			VAPID_PUBLIC_KEY: bindings.secret(),
			VAPID_PRIVATE_KEY: bindings.secret(),
			VAPID_SUBJECT: bindings.text("https://corrupt.zip"),
			NOTIFICATION_DISPATCH_SECRET: bindings.secret(),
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
			NOTIFICATIONS_QUEUE: bindings.queue<NotificationQueueMessage>({
				name: "dcidxr-notifications",
			}),
		},
	},
}));
