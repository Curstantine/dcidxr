import { env as cfEnv } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/node-postgres";

import { relations } from "db/relations";

function createDb() {
	return drizzle(cfEnv.HYPERDRIVE.connectionString, { relations });
}

type Db = ReturnType<typeof createDb>;

export const db: Db = new Proxy({} as Db, {
	get(_target, prop, receiver) {
		const instance = createDb();
		const value = Reflect.get(instance, prop, receiver);
		return typeof value === "function" ? value.bind(instance) : value;
	},
});
