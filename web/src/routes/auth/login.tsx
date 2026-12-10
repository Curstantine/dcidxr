import { Form } from "@base-ui/react/form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState } from "react";
import * as z from "zod/mini";

import { authClient } from "@/auth/client";
import { sessionQueryOptions } from "@/auth/func";

import { Button } from "@/components/button";
import { Field, FieldError, FieldLabel, FieldSeparator } from "@/components/field";
import { Input } from "@/components/input";
import { PasswordInput } from "@/components/password-input";
import { StatusAnnouncementBanner } from "@/components/status-announcement";

export const Route = createFileRoute("/auth/login")({
	validateSearch: z.object({
		hasAccess: z.optional(z.boolean()),
		error: z.optional(z.string()),
	}),
	beforeLoad: async ({ context }) => {
		const session = await context.queryClient.ensureQueryData(sessionQueryOptions());
		if (session) throw redirect({ to: "/" });
		return null;
	},
	component: RouteComponent,
});

const loginSchema = z.object({
	email: z.email("Enter a valid email address"),
	password: z.string().check(z.minLength(1, "Password is required")),
});

const ERROR_MESSAGES: Record<string, string> = {
	discord_unavailable: "Unable to verify Discord access right now. Please try again.",
	discord_auth_failed: "Failed to sign in with Discord. Please try again.",
	access_denied: "Discord authorization was cancelled.",
};

type FieldErrors = Partial<Record<keyof z.infer<typeof loginSchema>, string[] | undefined>>;

function RouteComponent() {
	const { hasAccess, error } = Route.useSearch();
	const queryClient = useQueryClient();
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
	const [isLoading, setIsLoading] = useState(false);

	const handleDiscordLogin = async () => {
		if (isLoading) return;
		setIsLoading(true);
		setFieldErrors({});
		try {
			queryClient.removeQueries({ queryKey: ["session"] });
			const result = await authClient.signIn.social({
				provider: "discord",
				callbackURL: "/",
				errorCallbackURL: "/auth/login",
			});
			if (result.error) {
				setFieldErrors({
					password: [result.error.message ?? "Failed to sign in with Discord."],
				});
			}
		} catch (err) {
			setFieldErrors({
				password: [err instanceof Error ? err.message : "Failed to sign in with Discord."],
			});
		} finally {
			setIsLoading(false);
		}
	};

	const handleEmailLogin = async (formValues: Form.Values) => {
		const parsed = loginSchema.safeParse(formValues);
		if (!parsed.success) {
			setFieldErrors(z.flattenError(parsed.error).fieldErrors);
			return;
		}

		setIsLoading(true);
		setFieldErrors({});

		try {
			const result = await authClient.signIn.email({
				email: parsed.data.email,
				password: parsed.data.password,
				callbackURL: "/",
			});

			if (result.error) {
				setFieldErrors({
					password: [result.error.message ?? "Invalid email or password."],
				});
			} else {
				queryClient.removeQueries({ queryKey: ["session"] });
			}
		} catch (err) {
			setFieldErrors({
				password: [err instanceof Error ? err.message : "An unexpected error occurred."],
			});
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<main className="mx-auto flex min-h-dvh flex-col items-center justify-center px-4 pb-12 sm:max-w-sm sm:px-0">
			<StatusAnnouncementBanner className="mb-4 w-full" />
			{hasAccess !== undefined && !hasAccess && (
				<div className="mb-4 w-full border border-destructive/40 bg-destructive/10 px-3 py-2 text-center text-xs text-destructive">
					<p>You do not have access to the required channels</p>
				</div>
			)}
			{error && (
				<div className="mb-4 w-full border border-destructive/40 bg-destructive/10 px-3 py-2 text-center text-xs text-destructive">
					<p>{ERROR_MESSAGES[error] ?? error}</p>
				</div>
			)}
			<h1 className="mb-6 text-2xl font-medium">Login</h1>

			<Form
				errors={fieldErrors}
				onFormSubmit={handleEmailLogin}
				className="mb-6 flex w-full flex-col gap-3"
			>
				<Field name="email">
					<FieldLabel htmlFor="email">Email</FieldLabel>
					<Input
						id="email"
						name="email"
						type="email"
						placeholder="you@example.com"
						autoComplete="username"
						spellCheck={false}
						enterKeyHint="next"
						required
					/>
					<FieldError />
				</Field>

				<Field name="password">
					<FieldLabel htmlFor="password">Password</FieldLabel>
					<PasswordInput
						id="password"
						name="password"
						placeholder="Password"
						autoComplete="current-password"
						enterKeyHint="done"
						required
					/>
					<FieldError />
				</Field>

				<Button type="submit" size="lg" disabled={isLoading}>
					{isLoading ? "Signing in..." : "Sign in with Email"}
				</Button>
			</Form>

			<FieldSeparator className="mt-1 mb-6 w-full">or</FieldSeparator>

			<Button
				type="button"
				size="lg"
				variant="discord"
				onClick={handleDiscordLogin}
				className="w-full"
			>
				<span aria-hidden className="iconify size-6 bxl--discord-alt" />
				Sign in with Discord
			</Button>

			<Link
				to="/legal"
				className="mt-8 text-xs text-muted-foreground transition-colors hover:text-foreground"
			>
				Privacy &amp; Terms
			</Link>
		</main>
	);
}
