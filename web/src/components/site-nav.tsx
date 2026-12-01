import { Link, useRouter } from "@tanstack/react-router";
import { LucideCircleHelp, LucideLogOut } from "lucide-react";

import { authClient } from "@/auth/client";

import { Button } from "@/components/button";

import { cn } from "@/utils/index";

import type { ReactNode } from "react";

type SiteNavProps = {
	current: "index" | "missing" | "users";
	title: ReactNode;
	isAdmin?: boolean;
};

export function SiteNav({ current, title, isAdmin }: SiteNavProps) {
	const router = useRouter();

	return (
		<nav
			aria-label="Primary"
			className="sticky top-0 z-50 flex h-10 items-center justify-between gap-2 bg-background py-2 text-sm"
		>
			<div className="flex flex-1 items-center gap-1">
				<Button
					size="sm"
					variant="ghost"
					nativeButton={false}
					aria-label="Search guide"
					title="Search guide"
					render={<Link to="/help" />}
					className="-ml-2 text-muted-foreground hover:text-foreground"
				>
					<LucideCircleHelp className="size-3.5" aria-hidden="true" />
				</Button>
				<ul className="flex items-center gap-1">
					<li>
						<Link
							to="/"
							aria-current={current === "index" ? "page" : undefined}
							className={cn(
								"rounded px-1.5 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
								current === "index"
									? "bg-accent font-medium text-foreground underline decoration-foreground/60 underline-offset-4"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							Index
						</Link>
					</li>
					<li>
						<Link
							to="/missing"
							aria-current={current === "missing" ? "page" : undefined}
							className={cn(
								"rounded px-1.5 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
								current === "missing"
									? "bg-accent font-medium text-foreground underline decoration-foreground/60 underline-offset-4"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							Missing
						</Link>
					</li>
					{isAdmin && (
						<li>
							<Link
								to="/users"
								aria-current={current === "users" ? "page" : undefined}
								className={cn(
									"rounded px-1.5 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
									current === "users"
										? "bg-accent font-medium text-foreground underline decoration-foreground/60 underline-offset-4"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								Users
							</Link>
						</li>
					)}
				</ul>
			</div>

			<h1 className="truncate text-sm font-normal">{title}</h1>

			<div className="flex flex-1 justify-end">
				<Button
					type="button"
					size="sm"
					variant="ghost"
					aria-label="Logout"
					onClick={async () => {
						await authClient.signOut();
						router.navigate({ to: "/auth/login" });
					}}
				>
					<LucideLogOut className="size-3.5" />
				</Button>
			</div>
		</nav>
	);
}
