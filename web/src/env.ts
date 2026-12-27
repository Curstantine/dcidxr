import { createEnv } from "@t3-oss/env-core";
import * as z from "zod/mini";

export const env = createEnv({
	server: {
		BETTER_AUTH_URL: z.string().check(z.url()),
		BETTER_AUTH_SECRET: z.string(),
		DISCORD_ID: z.string(),
		DISCORD_SECRET: z.string(),
		DISCORD_GUILD_ID: z.string(),
		DISCORD_ROLE_IDS: z.pipe(
			z._default(z.optional(z.string()), ""),
			z.transform((x) =>
				x
					.split(";")
					.map((s) => s.trim())
					.filter(Boolean),
			),
		),
		R2_PUBLIC_URL: z.optional(z.string().check(z.url())),
		GITHUB_DISPATCH_TOKEN: z.optional(z.string()),
		GITHUB_REPO: z.optional(z.string()),
		GITHUB_SYNC_WORKFLOW: z.optional(z.string()),
		GITHUB_SYNC_REF: z.optional(z.string()),
		VAPID_PUBLIC_KEY: z.optional(z.string()),
		VAPID_PRIVATE_KEY: z.optional(z.string()),
		VAPID_SUBJECT: z.optional(z.string()),
		NOTIFICATION_DISPATCH_SECRET: z.optional(z.string()),
	},

	/**
	 * The prefix that client-side variables must have. This is enforced both at
	 * a type-level and at runtime.
	 */
	clientPrefix: "VITE_",

	client: {
		VITE_SOURCE_URL: z.string().check(z.url()),
	},

	/**
	 * What object holds the environment variables at runtime. This is usually
	 * `process.env` or `import.meta.env`.
	 */
	runtimeEnv: {
		...import.meta.env,
		...process.env,
	},

	/**
	 * By default, this library will feed the environment variables directly to
	 * the Zod validator.
	 *
	 * This means that if you have an empty string for a value that is supposed
	 * to be a number (e.g. `PORT=` in a ".env" file), Zod will incorrectly flag
	 * it as a type mismatch violation. Additionally, if you have an empty string
	 * for a value that is supposed to be a string with a default value (e.g.
	 * `DOMAIN=` in an ".env" file), the default value will never be applied.
	 *
	 * In order to solve these issues, we recommend that all new projects
	 * explicitly specify this option as true.
	 */
	emptyStringAsUndefined: true,
});
