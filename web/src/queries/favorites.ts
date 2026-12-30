import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq } from "drizzle-orm";
import * as z from "zod/mini";

import { collectionCircle, userFavoriteCircle } from "db/schema";

import { collectionsAuthMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { positiveIdSchema } from "./validation-helpers";

import { db } from "@/db";

const toggleFavoriteCircleInput = z.object({
	circleId: positiveIdSchema,
	favorited: z.boolean(),
});

export const toggleFavoriteCircle = createServerFn({ method: "POST" })
	.validator(toggleFavoriteCircleInput)
	.middleware([collectionsAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { circleId, favorited } }) => {
		const userId = context.auth.session.user.id;

		if (favorited) {
			const [circle] = await db
				.select({ id: collectionCircle.id })
				.from(collectionCircle)
				.where(eq(collectionCircle.id, circleId))
				.limit(1);

			if (!circle) {
				setResponseStatus(404);
				throw new Error("Circle not found.");
			}

			await db.insert(userFavoriteCircle).values({ userId, circleId }).onConflictDoNothing();
		} else {
			await db
				.delete(userFavoriteCircle)
				.where(
					and(
						eq(userFavoriteCircle.userId, userId),
						eq(userFavoriteCircle.circleId, circleId),
					),
				);
		}

		return { circleId, favorited };
	});
