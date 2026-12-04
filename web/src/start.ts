import { createMiddleware, createStart } from "@tanstack/react-start";

import { runWithRequestContext } from "@/db";

const requestContextMiddleware = createMiddleware().server(({ next }) =>
	runWithRequestContext(() => Promise.resolve(next())),
);

export const startInstance = createStart(() => ({
	requestMiddleware: [requestContextMiddleware],
}));
