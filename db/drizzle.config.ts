import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: [".env.local", ".env", "../web/.env.local", "../web/.env"] });

if (!process.env.DATABASE_URL) {
	throw new Error("[drizzle]: DATABASE_URL is not set");
}

export default defineConfig({
	strict: true,
	out: "./drizzle",
	schema: "./src/schema.ts",
	dialect: "postgresql",
	dbCredentials: {
		url: process.env.DATABASE_URL,
	},
});
