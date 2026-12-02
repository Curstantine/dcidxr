import { wait } from "@jabascript/core";
import { sql } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/neon-serverless";

export async function wakeupDatabase(db: ReturnType<typeof drizzle>, retries = 3): Promise<void> {
	for (let i = 0; i < retries; i++) {
		try {
			console.log("Checking database connection (waking up if asleep)...");
			await db.execute(sql`SELECT 1`);
			console.log("Database is awake and ready!");
			return;
		} catch {
			console.warn(
				`Connection failed (Attempt ${i + 1}/${retries}). Retrying in 1 second...`,
			);
			await wait(1000);
		}
	}
	throw new Error("Failed to wake up the database after multiple attempts.");
}
