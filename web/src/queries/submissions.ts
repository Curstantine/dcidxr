import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, count, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { isAdminRole } from "@/auth/roles";

import {
	shareChannelEnum,
	sharedRelease,
	sharedReleaseSubmission,
	shareFormatKindEnum,
	submissionStatusEnum,
	user,
} from "db/schema";

import { adminAuthMiddleware, authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { DEFAULT_SORT, type SortOption } from "@/types/sort";

import {
	buildWeightedSearchVector,
	normalizeNullableText,
	parseCreatedAt,
	resolveManualMessageId,
	rethrowDbConstraintError,
} from "./mutation-helpers";
import {
	buildSortConfig,
	getSortNextPageParam,
	sortOptionSchema,
	type SortPageParam,
} from "./search-helpers";
import { downloadLinkMutationInput, infoLinkMutationInput } from "./sharing";
import {
	deleteUnreferencedR2Keys,
	isOwnedSubmissionImageKey,
	MAX_IMAGES_PER_RELEASE,
	normalizeSharingLinks,
	resolveR2ImageUrls,
	uploadOptimizedImagesToR2,
	validateImageFiles,
	validateImageKeys,
} from "./sharing-images";
import { nullableTrimmedStringSchema, positiveIdSchema } from "./validation-helpers";

import { dbNoCache as db } from "@/db";

export const MAX_PENDING_SUBMISSIONS_PER_USER = 10;
const PAGE_SIZE = 30;

export const submissionSearchInput = z.object({
	status: z.optional(z.enum(["all", ...submissionStatusEnum.enumValues])),
	channel: z._default(z.optional(z.enum(["all", ...shareChannelEnum.enumValues])), "all"),
	sort: sortOptionSchema,
});

export const fetchSubmissionsInput = z.object({
	status: z._default(z.optional(z.enum(["all", ...submissionStatusEnum.enumValues])), "all"),
	channel: z._default(z.optional(z.enum(["all", ...shareChannelEnum.enumValues])), "all"),
	sort: sortOptionSchema,
	cursor: z.optional(z.number()),
	cursorValue: z.optional(z.string()),
});

export const fetchSubmissions = createServerFn({ method: "GET" })
	.validator(fetchSubmissionsInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { status, channel, sort, cursor, cursorValue } }) => {
		const sessionUser = context.auth.session.user;
		const isAdmin = isAdminRole(sessionUser.role);
		const effectiveSort = sort ?? DEFAULT_SORT;

		type SubmissionQueryArgs = NonNullable<
			Parameters<typeof db.query.sharedReleaseSubmission.findMany>["0"]
		>;
		type SubmissionTable = Parameters<
			Extract<NonNullable<SubmissionQueryArgs["orderBy"]>, (...args: never[]) => unknown>
		>[0];

		const sortConfig = buildSortConfig<SubmissionTable>(
			effectiveSort,
			(t) => ({
				id: t.id,
				name: t.title,
				createdAt: t.createdAt,
				updatedAt: t.updatedAt,
			}),
			{ cursor, cursorValue },
		);

		const whereClause: NonNullable<SubmissionQueryArgs["where"]> = {
			...(isAdmin ? {} : { submittedByUserId: sessionUser.id }),
			...(status !== "all" ? { status } : {}),
			...(channel !== "all" ? { channel } : {}),
			...(sortConfig.cursorWhere ? { RAW: sortConfig.cursorWhere } : {}),
		};

		const isFirstPage = cursor === undefined;

		const [rows, statusCountRows] = await Promise.all([
			db.query.sharedReleaseSubmission.findMany({
				limit: PAGE_SIZE,
				columns: {
					id: true,
					channel: true,
					status: true,
					submittedByUserId: true,
					isAnonymous: true,
					title: true,
					event: true,
					artist: true,
					album: true,
					catalog: true,
					format: true,
					formatKind: true,
					genre: true,
					downloadLinks: true,
					infoLinks: true,
					images: true,
					notes: true,
					reviewedAt: true,
					reviewNote: true,
					approvedReleaseId: true,
					createdAt: true,
					updatedAt: true,
				},
				with: {
					submittedBy: {
						columns: {
							id: true,
							name: true,
							...(isAdmin ? { email: true } : {}),
						},
					},
					reviewedBy: {
						columns: {
							id: true,
							name: true,
						},
					},
				},
				where: whereClause,
				extras: sortConfig.extras,
				orderBy: sortConfig.orderBy,
			}),
			isFirstPage
				? db
						.select({
							status: sharedReleaseSubmission.status,
							total: count(),
						})
						.from(sharedReleaseSubmission)
						.where(
							isAdmin
								? undefined
								: eq(sharedReleaseSubmission.submittedByUserId, sessionUser.id),
						)
						.groupBy(sharedReleaseSubmission.status)
				: Promise.resolve(null),
		]);

		let summary: { pending: number; approved: number; rejected: number } | undefined;
		if (statusCountRows !== null) {
			summary = {
				pending: 0,
				approved: 0,
				rejected: 0,
			};

			for (const row of statusCountRows) {
				summary[row.status] = row.total;
			}
		}

		return {
			submissions: rows.map((row) => ({
				id: row.id,
				channel: row.channel,
				status: row.status,
				isAnonymous: row.isAnonymous,
				title: row.title,
				event: row.event,
				artist: row.artist,
				album: row.album,
				catalog: row.catalog,
				format: row.format,
				formatKind: row.formatKind,
				genre: row.genre,
				downloadLinks: row.downloadLinks,
				infoLinks: row.infoLinks,
				imageKeys: row.images,
				images: resolveR2ImageUrls(row.images),
				notes: row.notes,
				reviewedAt: row.reviewedAt,
				reviewNote: row.reviewNote,
				approvedReleaseId: row.approvedReleaseId,
				createdAt: row.createdAt,
				updatedAt: row.updatedAt,
				sortCursor: (row as typeof row & { sortCursor?: string }).sortCursor,
				submittedBy: row.submittedBy
					? {
							id: row.submittedBy.id,
							name: row.submittedBy.name,
							email:
								isAdmin && "email" in row.submittedBy
									? (row.submittedBy.email as string)
									: undefined,
						}
					: null,
				reviewedBy: row.reviewedBy
					? {
							id: row.reviewedBy.id,
							name: row.reviewedBy.name,
						}
					: null,
			})),
			summary,
		};
	});

export type FetchSubmissionsShape = Awaited<ReturnType<typeof fetchSubmissions>>;
export type SubmissionItem = FetchSubmissionsShape["submissions"][number];

export const submissionsInfiniteQueryOptions = ({
	status,
	channel,
	sort,
}: {
	status: z.infer<typeof fetchSubmissionsInput>["status"];
	channel: z.infer<typeof fetchSubmissionsInput>["channel"];
	sort?: SortOption;
}) => {
	const effectiveSort = sort ?? DEFAULT_SORT;

	return infiniteQueryOptions({
		queryKey: ["submissions", "list", status, channel, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchSubmissions({
				data: {
					status,
					channel,
					sort,
					cursor: pageParam?.cursor,
					cursorValue: pageParam?.cursorValue,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(lastPage.submissions, PAGE_SIZE, effectiveSort, (s) => s.title),
	});
};

export const fetchPendingSubmissionsCount = createServerFn({ method: "GET" })
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async () => {
		const [row] = await db
			.select({ total: count() })
			.from(sharedReleaseSubmission)
			.where(eq(sharedReleaseSubmission.status, "pending"));
		return row?.total ?? 0;
	});

export const pendingSubmissionsCountQueryOptions = () =>
	queryOptions({
		queryKey: ["submissions", "pendingCount"],
		queryFn: () => fetchPendingSubmissionsCount(),
		staleTime: 30_000,
	});

async function getUserPendingSubmissionCount(userId: string): Promise<number> {
	const [row] = await db
		.select({ total: count() })
		.from(sharedReleaseSubmission)
		.where(
			and(
				eq(sharedReleaseSubmission.submittedByUserId, userId),
				eq(sharedReleaseSubmission.status, "pending"),
			),
		);
	return row?.total ?? 0;
}

export const uploadSubmissionImages = createServerFn({ method: "POST" })
	.validator((data: unknown) => {
		if (!(data instanceof FormData)) {
			throw new Error("Expected multipart FormData.");
		}
		return data;
	})
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: formData }) => {
		const userId = context.auth.session.user.id;
		const rawSubmissionId = formData.get("submissionId");

		if (typeof rawSubmissionId === "string" && rawSubmissionId.trim().length > 0) {
			const parsedId = positiveIdSchema.safeParse(Number(rawSubmissionId));
			if (!parsedId.success) {
				setResponseStatus(400);
				throw new Error("Invalid submission ID.");
			}

			const [existing] = await db
				.select({
					id: sharedReleaseSubmission.id,
					submittedByUserId: sharedReleaseSubmission.submittedByUserId,
					status: sharedReleaseSubmission.status,
				})
				.from(sharedReleaseSubmission)
				.where(eq(sharedReleaseSubmission.id, parsedId.data))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Submission not found.");
			}
			if (
				existing.submittedByUserId !== userId &&
				!isAdminRole(context.auth.session.user.role)
			) {
				setResponseStatus(403);
				throw new Error("Forbidden");
			}
			if (existing.status !== "pending") {
				setResponseStatus(409);
				throw new Error("Reviewed submissions cannot be modified.");
			}
		} else {
			const pendingCount = await getUserPendingSubmissionCount(userId);
			if (pendingCount >= MAX_PENDING_SUBMISSIONS_PER_USER) {
				setResponseStatus(429);
				throw new Error(
					`You can have at most ${MAX_PENDING_SUBMISSIONS_PER_USER} pending submissions at a time.`,
				);
			}
		}

		const files = formData
			.getAll("files")
			.filter((entry): entry is File => entry instanceof File);

		validateImageFiles(files);

		return await uploadOptimizedImagesToR2(
			files,
			() => `submissions/${userId}/${crypto.randomUUID()}.webp`,
		);
	});

export const cleanupSubmissionImagesInput = z.object({
	keys: z.array(z.string().check(z.trim())),
});

export const cleanupSubmissionImages = createServerFn({ method: "POST" })
	.validator(cleanupSubmissionImagesInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { keys } }) => {
		const userId = context.auth.session.user.id;
		const safeKeys = keys.filter((k) => isOwnedSubmissionImageKey(userId, k));
		await deleteUnreferencedR2Keys(safeKeys);
		return { ok: true };
	});

const submissionMutationFields = {
	channel: z.enum(shareChannelEnum.enumValues),
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: nullableTrimmedStringSchema,
	album: nullableTrimmedStringSchema,
	event: nullableTrimmedStringSchema,
	catalog: nullableTrimmedStringSchema,
	format: nullableTrimmedStringSchema,
	formatKind: z.enum(shareFormatKindEnum.enumValues),
	genre: nullableTrimmedStringSchema,
	isAnonymous: z._default(z.optional(z.boolean()), false),
	downloadLinks: z
		.array(downloadLinkMutationInput)
		.check(z.minLength(1, "At least one download link is required")),
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: nullableTrimmedStringSchema,
};

export const createSharedReleaseSubmissionInput = z.object(submissionMutationFields);

export const updateSharedReleaseSubmissionInput = z.object({
	id: positiveIdSchema,
	...submissionMutationFields,
});

export const withdrawSharedReleaseSubmissionInput = z.object({
	id: positiveIdSchema,
});

function validateUserSubmissionImageKeys(
	userId: string,
	imageKeys: string[],
	existingKeys: string[] = [],
): string[] {
	const cleaned = imageKeys.filter((k) => k.length > 0);
	if (cleaned.length > MAX_IMAGES_PER_RELEASE) {
		setResponseStatus(400);
		throw new Error(`At most ${MAX_IMAGES_PER_RELEASE} cover images are allowed.`);
	}
	const existingSet = new Set(existingKeys);
	for (const key of cleaned) {
		if (!existingSet.has(key) && !isOwnedSubmissionImageKey(userId, key)) {
			setResponseStatus(403);
			throw new Error("Invalid cover image reference.");
		}
	}
	return cleaned;
}

export const createSharedReleaseSubmission = createServerFn({ method: "POST" })
	.validator(createSharedReleaseSubmissionInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const pendingCount = await getUserPendingSubmissionCount(userId);
		if (pendingCount >= MAX_PENDING_SUBMISSIONS_PER_USER) {
			setResponseStatus(429);
			throw new Error(
				`You can have at most ${MAX_PENDING_SUBMISSIONS_PER_USER} pending submissions at a time.`,
			);
		}

		const images = validateUserSubmissionImageKeys(userId, data.imageKeys);
		const { downloadLinks, infoLinks } = normalizeSharingLinks(data);

		const [inserted] = await db
			.insert(sharedReleaseSubmission)
			.values({
				channel: data.channel,
				status: "pending",
				submittedByUserId: userId,
				isAnonymous: data.isAnonymous,
				title: data.title,
				event: normalizeNullableText(data.event),
				artist: normalizeNullableText(data.artist),
				album: normalizeNullableText(data.album),
				catalog: normalizeNullableText(data.catalog),
				format: normalizeNullableText(data.format),
				formatKind: data.formatKind,
				genre: normalizeNullableText(data.genre),
				downloadLinks,
				infoLinks,
				images,
				notes: normalizeNullableText(data.notes),
			})
			.returning({
				id: sharedReleaseSubmission.id,
				title: sharedReleaseSubmission.title,
				channel: sharedReleaseSubmission.channel,
			});

		return inserted;
	});

export const updateSharedReleaseSubmission = createServerFn({ method: "POST" })
	.validator(updateSharedReleaseSubmissionInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const isAdmin = isAdminRole(context.auth.session.user.role);
		const [existing] = await db
			.select({
				id: sharedReleaseSubmission.id,
				submittedByUserId: sharedReleaseSubmission.submittedByUserId,
				status: sharedReleaseSubmission.status,
				images: sharedReleaseSubmission.images,
			})
			.from(sharedReleaseSubmission)
			.where(eq(sharedReleaseSubmission.id, data.id))
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Submission not found.");
		}
		if (!isAdmin && existing.submittedByUserId !== userId) {
			setResponseStatus(403);
			throw new Error("You can only edit your own submissions.");
		}
		if (existing.status !== "pending") {
			setResponseStatus(409);
			throw new Error("Reviewed submissions can no longer be edited.");
		}

		const images = isAdmin
			? validateImageKeys(data.channel, data.imageKeys)
			: validateUserSubmissionImageKeys(userId, data.imageKeys, existing.images);
		const { downloadLinks, infoLinks } = normalizeSharingLinks(data);

		const [updated] = await db
			.update(sharedReleaseSubmission)
			.set({
				channel: data.channel,
				isAnonymous: data.isAnonymous,
				title: data.title,
				event: normalizeNullableText(data.event),
				artist: normalizeNullableText(data.artist),
				album: normalizeNullableText(data.album),
				catalog: normalizeNullableText(data.catalog),
				format: normalizeNullableText(data.format),
				formatKind: data.formatKind,
				genre: normalizeNullableText(data.genre),
				downloadLinks,
				infoLinks,
				images,
				notes: normalizeNullableText(data.notes),
			})
			.where(
				and(
					eq(sharedReleaseSubmission.id, data.id),
					eq(sharedReleaseSubmission.status, "pending"),
					...(isAdmin ? [] : [eq(sharedReleaseSubmission.submittedByUserId, userId)]),
				),
			)
			.returning({
				id: sharedReleaseSubmission.id,
				title: sharedReleaseSubmission.title,
			});

		if (!updated) {
			setResponseStatus(409);
			throw new Error("Submission was already reviewed or removed.");
		}

		const removedKeys = existing.images.filter((k) => !images.includes(k));
		if (removedKeys.length > 0) {
			await deleteUnreferencedR2Keys(removedKeys);
		}

		return updated;
	});

export const withdrawSharedReleaseSubmission = createServerFn({ method: "POST" })
	.validator(withdrawSharedReleaseSubmissionInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { id } }) => {
		const userId = context.auth.session.user.id;
		const [deleted] = await db
			.delete(sharedReleaseSubmission)
			.where(
				and(
					eq(sharedReleaseSubmission.id, id),
					eq(sharedReleaseSubmission.submittedByUserId, userId),
					eq(sharedReleaseSubmission.status, "pending"),
				),
			)
			.returning({
				id: sharedReleaseSubmission.id,
				images: sharedReleaseSubmission.images,
			});

		if (!deleted) {
			const [existing] = await db
				.select({
					id: sharedReleaseSubmission.id,
					submittedByUserId: sharedReleaseSubmission.submittedByUserId,
					status: sharedReleaseSubmission.status,
				})
				.from(sharedReleaseSubmission)
				.where(eq(sharedReleaseSubmission.id, id))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Submission not found.");
			}
			if (existing.submittedByUserId !== userId) {
				setResponseStatus(403);
				throw new Error("You can only withdraw your own submissions.");
			}
			setResponseStatus(409);
			throw new Error("Reviewed submissions cannot be withdrawn.");
		}

		if (deleted.images.length > 0) {
			await deleteUnreferencedR2Keys(deleted.images);
		}

		return { ok: true };
	});

export const approveSharedReleaseSubmissionInput = z.object({
	id: positiveIdSchema,
	channel: z.enum(shareChannelEnum.enumValues),
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: nullableTrimmedStringSchema,
	album: nullableTrimmedStringSchema,
	event: nullableTrimmedStringSchema,
	catalog: nullableTrimmedStringSchema,
	format: nullableTrimmedStringSchema,
	formatKind: z.enum(shareFormatKindEnum.enumValues),
	genre: nullableTrimmedStringSchema,
	authorName: nullableTrimmedStringSchema,
	createdAt: z.optional(z.string().check(z.trim())),
	downloadLinks: z
		.array(downloadLinkMutationInput)
		.check(z.minLength(1, "At least one download link is required")),
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: nullableTrimmedStringSchema,
	reviewNote: z.optional(
		z.nullable(
			z.string().check(z.trim(), z.maxLength(500, "Note must be at most 500 characters")),
		),
	),
});

export const approveSharedReleaseSubmission = createServerFn({ method: "POST" })
	.validator(approveSharedReleaseSubmissionInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const adminId = context.auth.session.user.id;
		const images = validateImageKeys(data.channel, data.imageKeys);
		const { downloadLinks, infoLinks } = normalizeSharingLinks(data);
		const createdAt = parseCreatedAt(data.createdAt);
		const messageId = resolveManualMessageId();

		const artist = normalizeNullableText(data.artist);
		const album = normalizeNullableText(data.album);
		const event = normalizeNullableText(data.event);
		const catalog = normalizeNullableText(data.catalog);
		const format = normalizeNullableText(data.format);
		const genre = normalizeNullableText(data.genre);
		const notes = normalizeNullableText(data.notes);
		const reviewNote = normalizeNullableText(data.reviewNote);

		const metaText = [artist, album, event, catalog, genre].filter(Boolean).join(" ");
		const searchVector = buildWeightedSearchVector({
			a: data.title,
			b: metaText,
			c: notes ?? "",
		});

		let previousImages: string[] = [];

		try {
			const result = await db.transaction(async (tx) => {
				const [existing] = await tx
					.select({
						id: sharedReleaseSubmission.id,
						status: sharedReleaseSubmission.status,
						submittedByUserId: sharedReleaseSubmission.submittedByUserId,
						isAnonymous: sharedReleaseSubmission.isAnonymous,
						images: sharedReleaseSubmission.images,
					})
					.from(sharedReleaseSubmission)
					.where(eq(sharedReleaseSubmission.id, data.id))
					.for("update");

				if (!existing) {
					setResponseStatus(404);
					throw new Error("Submission not found.");
				}
				if (existing.status !== "pending") {
					setResponseStatus(409);
					throw new Error("Submission has already been reviewed.");
				}

				previousImages = existing.images;

				const explicitAuthorName = normalizeNullableText(data.authorName);
				let submitterName: string | null = null;
				if (
					explicitAuthorName === null &&
					!existing.isAnonymous &&
					existing.submittedByUserId
				) {
					const [submitter] = await tx
						.select({ name: user.name })
						.from(user)
						.where(eq(user.id, existing.submittedByUserId))
						.limit(1);
					submitterName = submitter?.name ?? null;
				}

				const resolvedAuthorName =
					explicitAuthorName ?? (existing.isAnonymous ? "Anonymous" : submitterName);

				const [inserted] = await tx
					.insert(sharedRelease)
					.values({
						channel: data.channel,
						messageId,
						createdAt,
						authorName: resolvedAuthorName,
						title: data.title,
						event,
						artist,
						album,
						catalog,
						format,
						formatKind: data.formatKind,
						genre,
						downloadLinks,
						infoLinks,
						images,
						notes,
						modifiedAt: new Date(),
						searchVector,
					})
					.returning({
						id: sharedRelease.id,
						title: sharedRelease.title,
						channel: sharedRelease.channel,
					});

				await tx
					.update(sharedReleaseSubmission)
					.set({
						channel: data.channel,
						status: "approved",
						title: data.title,
						event,
						artist,
						album,
						catalog,
						format,
						formatKind: data.formatKind,
						genre,
						downloadLinks,
						infoLinks,
						images,
						notes,
						reviewedByUserId: adminId,
						reviewedAt: new Date(),
						reviewNote,
						approvedReleaseId: inserted.id,
					})
					.where(eq(sharedReleaseSubmission.id, data.id));

				return inserted;
			});

			const removedKeys = previousImages.filter((k) => !images.includes(k));
			if (removedKeys.length > 0) {
				await deleteUnreferencedR2Keys(removedKeys);
			}

			return result;
		} catch (error) {
			rethrowDbConstraintError(error, "Failed to approve submission due to a conflict.");
		}
	});

export const rejectSharedReleaseSubmissionInput = z.object({
	id: positiveIdSchema,
	reviewNote: z.optional(
		z.nullable(
			z
				.string()
				.check(z.trim(), z.maxLength(500, "Rejection note must be at most 500 characters")),
		),
	),
});

export const rejectSharedReleaseSubmission = createServerFn({ method: "POST" })
	.validator(rejectSharedReleaseSubmissionInput)
	.middleware([adminAuthMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const adminId = context.auth.session.user.id;
		const reviewNote = normalizeNullableText(data.reviewNote);
		const reviewedAt = new Date();

		const result = await db.execute<{ id: number; images: string[] }>(sql`
			WITH target AS (
				SELECT id, images
				FROM ${sharedReleaseSubmission}
				WHERE id = ${data.id} AND status = 'pending'
				FOR UPDATE
			)
			UPDATE ${sharedReleaseSubmission} AS s
			SET status = 'rejected',
				reviewed_by_user_id = ${adminId},
				reviewed_at = ${reviewedAt},
				review_note = ${reviewNote},
				images = ARRAY[]::text[],
				updated_at = ${reviewedAt}
			FROM target
			WHERE s.id = target.id
			RETURNING s.id, target.images
		`);

		const rejected = result.rows[0];

		if (!rejected) {
			const [existing] = await db
				.select({ id: sharedReleaseSubmission.id })
				.from(sharedReleaseSubmission)
				.where(eq(sharedReleaseSubmission.id, data.id))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Submission not found.");
			}
			setResponseStatus(409);
			throw new Error("Submission has already been reviewed.");
		}

		if (rejected.images.length > 0) {
			await deleteUnreferencedR2Keys(rejected.images);
		}

		return { ok: true };
	});
