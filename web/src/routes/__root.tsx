import { noop } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Scripts } from "@tanstack/react-router";
import React, { Suspense } from "react";

import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";

import { NotFound } from "@/components/not-found";
import { Toaster } from "@/components/toast";

import { statusAnnouncementQueryOptions } from "@/queries/meta";

import { FONT_INIT_SCRIPT } from "@/utils/font";
import { THEME_INIT_SCRIPT } from "@/utils/theme";

import type { QueryClient } from "@tanstack/react-query";

import appCss from "../styles.css?url";

interface MyRouterContext {
	queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<MyRouterContext>()({
	notFoundComponent: NotFound,
	loader: ({ context }) => {
		context.queryClient.query(statusAnnouncementQueryOptions()).catch(noop);
	},
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ name: "color-scheme", content: "light dark" },
			{ title: m.site_name() },
		],
		scripts: [{ children: THEME_INIT_SCRIPT }, { children: FONT_INIT_SCRIPT }],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", type: "image/x-icon", href: "/favicon.ico" },
			{ rel: "icon", type: "image/png", href: "/icon.png" },
			{ rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch.png" },
			{ rel: "manifest", href: "/manifest.json" },
		],
	}),
	shellComponent: RootDocument,
});

const TanStackDevtools =
	process.env.NODE_ENV === "production"
		? () => null
		: React.lazy(() =>
				Promise.all([
					import("@tanstack/react-devtools"),
					import("@/integrations/router/devtools"),
					import("@/integrations/query/devtools"),
					import("@/integrations/pacer/devtools"),
				]).then(([devtools, routerDevtools, queryDevtools, pacerDevtools]) => ({
					default: () => (
						<devtools.TanStackDevtools
							eventBusConfig={{ debug: false }}
							config={{ position: "bottom-right" }}
							plugins={[
								routerDevtools.default,
								queryDevtools.default,
								pacerDevtools.default,
							]}
						/>
					),
				})),
			);

function RootDocument({ children }: { children: React.ReactNode }) {
	return (
		<html lang={getLocale()} suppressHydrationWarning>
			<head>
				<HeadContent />
			</head>
			<body className="font-sans wrap-anywhere antialiased selection:bg-[rgba(79,184,178,0.24)]">
				{children}
				<Suspense>
					<TanStackDevtools />
				</Suspense>
				<Scripts />
				<Toaster />
			</body>
		</html>
	);
}
