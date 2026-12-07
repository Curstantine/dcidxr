import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";

import { runWithRequestContext } from "@/db";

const csrfMiddleware = createCsrfMiddleware({
	filter: (ctx) => ctx.handlerType === "serverFn",
});

const requestContextMiddleware = createMiddleware().server(({ next }) =>
	runWithRequestContext(() => Promise.resolve(next())),
);

export const startInstance = createStart(() => ({
	requestMiddleware: [csrfMiddleware, requestContextMiddleware],
}));
