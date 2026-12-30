import { Form } from "@base-ui/react/form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState } from "react";
import * as z from "zod/mini";

import { authClient } from "@/auth/client";
import { sessionQueryOptions } from "@/auth/func";
import { getDefaultRouteForRole } from "@/auth/roles";

import { m } from "@/paraglide/messages";

import { Button } from "@/components/button";
import { Field, FieldError, FieldLabel, FieldSeparator } from "@/components/field";
import { Input } from "@/components/input";
import { LocaleSelector } from "@/components/locale-selector";
import { PasswordInput } from "@/components/password-input";
import { StatusAnnouncementBanner } from "@/components/status-announcement";

import { FormAlert } from "@/integrations/form";

export const Route = createFileRoute("/auth/login")({
	head: () => ({
		meta: [{ title: m.meta_title_login() }],
	}),
	validateSearch: z.object({
		hasAccess: z.optional(z.boolean()),
		error: z.optional(z.string()),
	}),
	beforeLoad: async ({ context }) => {
		const session = await context.queryClient.ensureQueryData(sessionQueryOptions());
		if (session) throw redirect({ to: getDefaultRouteForRole(session.user.role) });
		return null;
	},
	component: RouteComponent,
});

function createLoginSchema() {
	return z.object({
		email: z.email(m.validation_valid_email()),
		password: z.string().check(z.minLength(1, m.validation_password_required())),
	});
}

function getErrorMessage(code: string): string {
	switch (code) {
		case "discord_unavailable":
			return m.auth_error_discord_unavailable();
		case "discord_auth_failed":
			return m.auth_error_discord_auth_failed();
		case "access_denied":
			return m.auth_error_access_denied();
		default:
			return code;
	}
}

type FieldErrors = Partial<Record<"email" | "password", string[] | undefined>>;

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
					password: [result.error.message ?? m.auth_error_discord_auth_failed()],
				});
			}
		} catch (err) {
			setFieldErrors({
				password: [err instanceof Error ? err.message : m.auth_error_discord_auth_failed()],
			});
		} finally {
			setIsLoading(false);
		}
	};

	const handleEmailLogin = async (formValues: Form.Values) => {
		const parsed = createLoginSchema().safeParse(formValues);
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
					password: [result.error.message ?? m.auth_invalid_credentials()],
				});
			} else {
				queryClient.removeQueries({ queryKey: ["session"] });
			}
		} catch (err) {
			setFieldErrors({
				password: [err instanceof Error ? err.message : m.common_error_generic()],
			});
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<main className="mx-auto flex min-h-dvh flex-col items-center justify-center px-4 pb-12 sm:max-w-sm sm:px-0">
			<StatusAnnouncementBanner className="mb-4 w-full" />
			<FormAlert
				error={hasAccess !== undefined && !hasAccess ? m.auth_no_access() : null}
				className="mb-4 w-full text-center"
			/>
			<FormAlert
				error={error ? getErrorMessage(error) : null}
				className="mb-4 w-full text-center"
			/>
			<h1 className="mb-6 text-2xl font-medium">{m.auth_login_title()}</h1>

			<Form
				errors={fieldErrors}
				onFormSubmit={handleEmailLogin}
				className="mb-6 flex w-full flex-col gap-3"
			>
				<Field name="email">
					<FieldLabel htmlFor="email">{m.auth_email_label()}</FieldLabel>
					<Input
						id="email"
						name="email"
						type="email"
						placeholder={m.auth_email_placeholder()}
						autoComplete="username"
						spellCheck={false}
						enterKeyHint="next"
						required
					/>
					<FieldError />
				</Field>

				<Field name="password">
					<FieldLabel htmlFor="password">{m.auth_password_label()}</FieldLabel>
					<PasswordInput
						id="password"
						name="password"
						placeholder={m.auth_password_placeholder()}
						autoComplete="current-password"
						enterKeyHint="done"
						required
					/>
					<FieldError />
				</Field>

				<Button type="submit" size="lg" disabled={isLoading}>
					{isLoading ? m.auth_signing_in() : m.auth_sign_in_email()}
				</Button>
			</Form>

			<FieldSeparator className="mt-1 mb-6 w-full">{m.common_or()}</FieldSeparator>

			<Button
				type="button"
				size="lg"
				variant="discord"
				disabled={isLoading}
				onClick={handleDiscordLogin}
				className="w-full"
			>
				<span aria-hidden className="iconify size-6 bxl--discord-alt" />
				{m.auth_sign_in_discord()}
			</Button>

			<div className="mt-8 flex items-center gap-4">
				<LocaleSelector side="top" />
				<Link
					to="/legal"
					className="text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					{m.nav_legal()}
				</Link>
			</div>
		</main>
	);
}
