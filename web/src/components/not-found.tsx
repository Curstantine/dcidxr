import { Link } from "@tanstack/react-router";

import { m } from "@/paraglide/messages";

export function NotFound() {
	return (
		<div className="flex min-h-dvh flex-col items-center justify-center gap-4">
			<h1 className="text-4xl font-bold">404</h1>
			<p className="text-lg text-muted-foreground">{m.not_found_description()}</p>
			<Link to="/" className="text-primary hover:underline">
				{m.not_found_home()}
			</Link>
		</div>
	);
}
