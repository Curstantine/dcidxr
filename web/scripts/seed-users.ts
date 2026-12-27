import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin } from "better-auth/plugins/admin";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

import { relations } from "db/relations";
import * as schema from "db/schema";

import { ac, isAdminRole, roles } from "../src/auth/roles.ts";

config({ path: [".env.local", ".env"] });

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");

const db = drizzle(process.env.DATABASE_URL, { relations });

const auth = betterAuth({
	database: drizzleAdapter(db, { provider: "pg", schema }),
	emailAndPassword: {
		enabled: true,
	},
	plugins: [admin({ ac, roles, defaultRole: "user", adminRoles: ["admin"] })],
});

const split = process.env.ADMIN_USERS?.split(";");
if (split === undefined || split.length === 0 || split.length % 2 !== 0)
	throw new Error("ADMIN_USERS is not set or invalid");

const users = split.reduce(
	(acc, val, i, arr) => {
		if (i % 2 === 0) {
			const email = val.trim().toLowerCase();
			const password = arr[i + 1];
			if (!email || !password) {
				throw new Error("ADMIN_USERS entries must have non-empty email and password");
			}
			acc.push({ email, password });
		}
		return acc;
	},
	[] as { email: string; password: string }[],
);

console.log(`Found ${users.length} admin user(s) to process.`);

try {
	for (const { email, password } of users) {
		const name = email.split("@")[0];
		const existing = await db.query.user.findFirst({
			columns: { id: true, role: true },
			where: { email },
		});

		if (existing) {
			if (isAdminRole(existing.role)) {
				console.log(`Skipping ${email} — already an admin.`);
				continue;
			}

			await db
				.update(schema.user)
				.set({ role: "admin" })
				.where(eq(schema.user.id, existing.id));
			console.log(`Promoted existing user ${email} (id: ${existing.id}) to admin.`);
			continue;
		}

		const result = await auth.api.createUser({
			body: { email, password, name, role: "admin" },
		});

		console.log(`Created admin user ${email} (id: ${result.user.id}).`);
	}
} finally {
	await db.$client.end();
}
