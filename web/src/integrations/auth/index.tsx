import { createMiddleware } from "@tanstack/react-start";

import {
	ensureAdminSessionUtil,
	ensureCollectionsSessionUtil,
	ensureSessionUtil,
} from "@/auth/func";

export const authMiddleware = createMiddleware().server(async ({ next }) => {
	const auth = await ensureSessionUtil();
	return await next({ context: { auth } });
});

export const collectionsAuthMiddleware = createMiddleware().server(async ({ next }) => {
	const auth = await ensureCollectionsSessionUtil();
	return await next({ context: { auth } });
});

export const adminAuthMiddleware = createMiddleware().server(async ({ next }) => {
	const auth = await ensureAdminSessionUtil();
	return await next({ context: { auth } });
});
