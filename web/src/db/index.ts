import { env as cfEnv, waitUntil } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/node-postgres";
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "pg";

import { relations } from "db/relations";

function createDrizzle(pool: Pool) {
	return drizzle({ client: pool, relations });
}

type Db = ReturnType<typeof createDrizzle>;
type HyperdriveBinding = "HYPERDRIVE" | "HYPERDRIVE_CACHE_DISABLED";

type DbSlot = {
	pool: Pool;
	db: Db;
};

type RequestStore = {
	cached?: DbSlot;
	noCache?: DbSlot;
	sessionPromise?: Promise<unknown>;
};

const requestStore = new AsyncLocalStorage<RequestStore>();

function getStoreDb(
	store: RequestStore,
	key: "cached" | "noCache",
	binding: HyperdriveBinding,
): Db {
	if (!store[key]) {
		const pool = new Pool({
			connectionString: cfEnv[binding].connectionString,
			max: 5,
		});
		store[key] = { pool, db: createDrizzle(pool) };
	}
	return store[key].db;
}

export async function runWithRequestContext<T>(fn: () => Promise<T>): Promise<T> {
	return requestStore.run({}, async () => {
		try {
			return await fn();
		} finally {
			const store = requestStore.getStore();
			const pools = [store?.cached?.pool, store?.noCache?.pool].filter(
				(pool): pool is Pool => pool !== undefined,
			);
			if (pools.length > 0) {
				const endPromise = Promise.all(pools.map((pool) => pool.end().catch(() => {})));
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

function createDbProxy(key: "cached" | "noCache", binding: HyperdriveBinding): Db {
	return new Proxy({} as Db, {
		get(_target, prop, receiver) {
			const store = requestStore.getStore();
			const instance = store
				? getStoreDb(store, key, binding)
				: createDrizzle(
						new Pool({
							connectionString: cfEnv[binding].connectionString,
							max: 1,
						}),
					);
			const value = Reflect.get(instance, prop, receiver);
			return typeof value === "function" ? value.bind(instance) : value;
		},
	});
}

export const db: Db = createDbProxy("cached", "HYPERDRIVE");
export const dbNoCache: Db = createDbProxy("noCache", "HYPERDRIVE_CACHE_DISABLED");
