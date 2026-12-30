import { env as cfEnv, waitUntil } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/node-postgres";
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "pg";

import { relations } from "db/relations";

function createDrizzle(pool: Pool) {
	return drizzle({ client: pool, relations });
}

type Db = ReturnType<typeof createDrizzle>;
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbExecutor = Db | DbTx;

type RequestStore = {
	pool?: Pool;
	db?: Db;
	sessionPromise?: Promise<unknown>;
};

const requestStore = new AsyncLocalStorage<RequestStore>();

function getStoreDb(store: RequestStore): Db {
	if (!store.db) {
		const pool = new Pool({
			connectionString: cfEnv.HYPERDRIVE_CACHE_DISABLED.connectionString,
			max: 5,
		});
		store.pool = pool;
		store.db = createDrizzle(pool);
	}
	return store.db;
}

export async function runWithRequestContext<T>(fn: () => Promise<T>): Promise<T> {
	return requestStore.run({}, async () => {
		try {
			return await fn();
		} finally {
			const store = requestStore.getStore();
			if (store?.pool) {
				const endPromise = store.pool.end().catch(() => {});
				try {
					waitUntil(endPromise);
				} catch {
					await endPromise;
				}
			}
		}
	});
}

export function getOrLoadRequestSession<T>(loader: () => Promise<T>): Promise<T> {
	const store = requestStore.getStore();
	if (!store) return loader();
	if (!store.sessionPromise) {
		store.sessionPromise = loader().catch((error) => {
			store.sessionPromise = undefined;
			throw error;
		});
	}
	return store.sessionPromise as Promise<T>;
}

export const db: Db = new Proxy({} as Db, {
	get(_target, prop, receiver) {
		const store = requestStore.getStore();
		if (!store) {
			throw new Error(
				"Database accessed outside runWithRequestContext(). Wrap the entrypoint or background task in runWithRequestContext.",
			);
		}
		const instance = getStoreDb(store);
		const value = Reflect.get(instance, prop, receiver);
		return typeof value === "function" ? value.bind(instance) : value;
	},
});
