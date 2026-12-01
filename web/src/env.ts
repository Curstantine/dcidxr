import { createEnv } from "@t3-oss/env-core";
import * as z from "zod/mini";

export const env = createEnv({
	server: {
		DATABASE_URL: z.string(),
		BETTER_AUTH_URL: z.string().check(z.url()),
		BETTER_AUTH_SECRET: z.string(),
		DISCORD_ID: z.string(),
		DISCORD_SECRET: z.string(),
		DISCORD_GUILD_ID: z.string(),
		DISCORD_ROLE_IDS: z.pipe(
			z.string(),
			z.transform((x) => x.split(";")),
		),
		ADMIN_USERS: z._default(
			z.optional(
				z.pipe(
					z.string(),
					z.transform((raw) => {
						const parts = raw.split(";");
						if (parts.length % 2 !== 0) {
							throw new Error(
								"ADMIN_USERS must contain semicolon-separated email;password pairs",
							);
						}

						const emails: string[] = [];
						for (let i = 0; i < parts.length; i += 2) {
							const email = parts[i].trim().toLowerCase();
							const password = parts[i + 1];
							if (!email || !password) {
								throw new Error(
									"ADMIN_USERS entries must have non-empty email and password",
								);
							}
							emails.push(email);
						}

						return emails;
					}),
				),
			),
			[],
		),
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
