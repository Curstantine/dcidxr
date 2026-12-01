import { createMiddleware } from "@tanstack/react-start";

import { ensureAdminSessionUtil, ensureSessionUtil } from "@/auth/func";

export const authMiddleware = createMiddleware().server(async ({ next }) => {
	const auth = await ensureSessionUtil();
	return await next({ context: { auth } });
});

export const adminAuthMiddleware = createMiddleware().server(async ({ next }) => {
	const auth = await ensureAdminSessionUtil();
	return await next({ context: { auth } });
});
