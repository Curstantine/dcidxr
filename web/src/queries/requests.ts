import { infiniteQueryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseStatus } from "@tanstack/react-start/server";
import { and, count, eq, sql } from "drizzle-orm";
import * as z from "zod/mini";

import { isAdminRole } from "@/auth/roles";

import {
	requestFormatKindEnum,
	sharedRelease,
	sharedReleaseSubmission,
	uploadRequest,
	uploadRequestStatusEnum,
} from "db/schema";

import { authMiddleware } from "@/integrations/auth";
import { loggingMiddleware } from "@/integrations/logging";

import { MAX_IMAGES_PER_RELEASE } from "@/types/sharing";

import { normalizeSharedReleaseMetadata } from "./mutation-helpers";
import {
	applySearchAndSort,
	cursorInputFields,
	getSortNextPageParam,
	normalizeSearch,
	type QueryTable,
	resolveEffectiveSort,
	type SearchWeight,
	type SortPageParam,
	sortOptionSchema,
	trimmedSearchSchema,
} from "./search-helpers";
import {
	deleteUnreferencedR2Keys,
	extractFormDataFiles,
	isOwnedRequestImageKey,
	resolveR2ImageUrls,
	uploadOptimizedImagesToR2,
	validateImageFiles,
} from "./sharing-images";
import {
	deletePendingSync,
	dispatchPendingSyncWorkflow,
	enqueuePendingSync,
} from "./sync-dispatch";
import {
	assertFormData,
	idInputSchema,
	infoLinkMutationInput,
	normalizeInfoLinks,
	nullableTrimmedStringSchema,
	positiveCoercedIdSchema,
	positiveIdSchema,
} from "./validation-helpers";

import { db } from "@/db";
import {
	createPersonalAccountNotification,
	triggerPendingPushDispatch,
} from "@/notifications/dispatch";

export const MAX_OPEN_REQUESTS_PER_USER = 10;
const PAGE_SIZE = 50;

const requestsRouteSearchFields = {
	search: trimmedSearchSchema,
	searchType: z._default(z.optional(z.enum(["all", "artist", "title", "event"])), "all"),
	status: z._default(z.optional(z.enum(["all", ...uploadRequestStatusEnum.enumValues])), "open"),
	format: z._default(z.optional(z.enum(["all", ...requestFormatKindEnum.enumValues])), "all"),
	requestId: positiveCoercedIdSchema,
	sort: sortOptionSchema,
};

export const requestsRouteSearchInput = z.object(requestsRouteSearchFields);

const fetchRequestsInput = z.object({
	...requestsRouteSearchFields,
	...cursorInputFields,
});

export const fetchUploadRequests = createServerFn({ method: "GET" })
	.validator(fetchRequestsInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(
		async ({
			context,
			data: {
				search,
				searchType,
				status,
				format,
				requestId,
				sort,
				cursor,
				cursorValue,
				cursorRank,
			},
		}) => {
			const sessionUser = context.auth.session.user;
			const isAdmin = isAdminRole(sessionUser.role);
			const { sv } = normalizeSearch(search);
			const hasSearch = sv !== undefined;
			const effectiveSort = resolveEffectiveSort(sort, hasSearch);

			type RequestTable = QueryTable<typeof db.query.uploadRequest.findMany>;

			const searchWeight: SearchWeight | undefined =
				searchType === "title"
					? "a"
					: searchType === "artist"
						? "b"
						: searchType === "event"
							? "c"
							: undefined;

			const sortResult = applySearchAndSort<RequestTable>({
				effectiveSort,
				searchWeight,
				sv,
				cursor,
				cursorValue,
				cursorRank,
				getColumns: (t) => ({
					id: t.id,
					name: t.title,
					createdAt: t.createdAt,
					updatedAt: t.updatedAt,
				}),
			});

			const where = {
				...(requestId !== undefined ? { id: requestId } : {}),
				...(requestId === undefined && status !== "all" ? { status } : {}),
				...(requestId === undefined && format !== "all" ? { formatKind: format } : {}),
				...(sortResult.rawWhere ? { RAW: sortResult.rawWhere } : {}),
			};

			const isFirstPage = cursor === undefined;

			const [rows, statusCountRows, userOpenRow] = await Promise.all([
				db.query.uploadRequest.findMany({
					limit: PAGE_SIZE,
					columns: {
						id: true,
						status: true,
						requestedByUserId: true,
						isAnonymous: true,
						title: true,
						artist: true,
						event: true,
						catalog: true,
						format: true,
						formatKind: true,
						genre: true,
						infoLinks: true,
						images: true,
						notes: true,
						fulfilledReleaseId: true,
						fulfilledAt: true,
						createdAt: true,
						updatedAt: true,
					},
					with: {
						requestedBy: {
							columns: {
								id: true,
								name: true,
								...(isAdmin ? { email: true } : {}),
							},
						},
						fulfilledRelease: {
							columns: {
								id: true,
								channel: true,
								title: true,
								artist: true,
								event: true,
								catalog: true,
								format: true,
								formatKind: true,
								linkStatus: true,
							},
						},
					},
					where,
					extras: {
						...sortResult.extras,
						pendingSubmissionsCount: (t) =>
							sql<number>`(SELECT count(*)::int FROM ${sharedReleaseSubmission} WHERE ${sharedReleaseSubmission.requestId} = ${t.id} AND ${sharedReleaseSubmission.status} = 'pending')`,
					},
					orderBy: sortResult.orderBy,
				}),
				isFirstPage
					? db
							.select({
								status: uploadRequest.status,
								total: count(),
							})
							.from(uploadRequest)
							.groupBy(uploadRequest.status)
					: Promise.resolve(null),
				isFirstPage && !isAdmin
					? db
							.select({ total: count() })
							.from(uploadRequest)
							.where(
								and(
									eq(uploadRequest.requestedByUserId, sessionUser.id),
									eq(uploadRequest.status, "open"),
								),
							)
							.then((res) => res[0]?.total ?? 0)
					: Promise.resolve(0),
			]);

			let summary: { open: number; fulfilled: number; userOpen: number } | undefined;
			if (statusCountRows !== null) {
				summary = { open: 0, fulfilled: 0, userOpen: userOpenRow };
				for (const row of statusCountRows) {
					summary[row.status] = row.total;
				}
			}

			return {
				requests: rows.map((row) => {
					const isOwner = row.requestedByUserId === sessionUser.id;
					const hideRequester = row.isAnonymous && !isAdmin && !isOwner;
					return {
						id: row.id,
						status: row.status,
						isAnonymous: row.isAnonymous,
						isOwner,
						title: row.title,
						artist: row.artist,
						event: row.event,
						catalog: row.catalog,
						format: row.format,
						formatKind: row.formatKind,
						genre: row.genre,
						infoLinks: row.infoLinks,
						imageKeys: row.images,
						images: resolveR2ImageUrls(row.images),
						notes: row.notes,
						fulfilledReleaseId: row.fulfilledReleaseId,
						fulfilledRelease: row.fulfilledRelease
							? {
									id: row.fulfilledRelease.id,
									channel: row.fulfilledRelease.channel,
									title: row.fulfilledRelease.title,
									artist: row.fulfilledRelease.artist,
									event: row.fulfilledRelease.event,
									catalog: row.fulfilledRelease.catalog,
									format: row.fulfilledRelease.format,
									formatKind: row.fulfilledRelease.formatKind,
									linkStatus: row.fulfilledRelease.linkStatus,
								}
							: null,
						fulfilledAt: row.fulfilledAt,
						pendingSubmissionsCount: Number(
							(row as typeof row & { pendingSubmissionsCount?: number })
								.pendingSubmissionsCount ?? 0,
						),
						createdAt: row.createdAt,
						updatedAt: row.updatedAt,
						rank: (row as typeof row & { rank?: number }).rank,
						sortCursor: (row as typeof row & { sortCursor?: string }).sortCursor,
						requestedBy:
							hideRequester || !row.requestedBy
								? null
								: {
										id: row.requestedBy.id,
										name: row.requestedBy.name,
										email:
											isAdmin && "email" in row.requestedBy
												? (row.requestedBy.email as string)
												: undefined,
									},
					};
				}),
				summary,
			};
		},
	);

export type FetchUploadRequestsShape = Awaited<ReturnType<typeof fetchUploadRequests>>;
export type UploadRequestItem = FetchUploadRequestsShape["requests"][number];

export const uploadRequestsInfiniteQueryOptions = ({
	search,
	searchType,
	status,
	format,
	requestId,
	sort,
}: z.input<typeof requestsRouteSearchInput>) => {
	const hasSearch = Boolean(search?.trim());
	const effectiveSort = resolveEffectiveSort(sort, hasSearch);

	return infiniteQueryOptions({
		queryKey: ["uploadRequests", search, searchType, status, format, requestId, sort],
		initialPageParam: undefined as SortPageParam,
		queryFn: ({ pageParam }) =>
			fetchUploadRequests({
				data: {
					search,
					searchType,
					status,
					format,
					requestId,
					sort,
					...pageParam,
				},
			}),
		getNextPageParam: (lastPage) =>
			getSortNextPageParam(lastPage.requests, PAGE_SIZE, effectiveSort, (r) => r.title),
	});
};

async function getUserOpenRequestCount(userId: string): Promise<number> {
	const [row] = await db
		.select({ total: count() })
		.from(uploadRequest)
		.where(and(eq(uploadRequest.requestedByUserId, userId), eq(uploadRequest.status, "open")));
	return row?.total ?? 0;
}

function validateUserRequestImageKeys(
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
		if (!existingSet.has(key) && !isOwnedRequestImageKey(userId, key)) {
			setResponseStatus(403);
			throw new Error("Invalid cover image reference.");
		}
	}
	return cleaned;
}

export const uploadRequestImages = createServerFn({ method: "POST" })
	.validator(assertFormData)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: formData }) => {
		const userId = context.auth.session.user.id;
		const isAdmin = isAdminRole(context.auth.session.user.role);
		const rawRequestId = formData.get("requestId");

		if (typeof rawRequestId === "string" && rawRequestId.trim().length > 0) {
			const parsedId = positiveIdSchema.safeParse(Number(rawRequestId));
			if (!parsedId.success) {
				setResponseStatus(400);
				throw new Error("Invalid request ID.");
			}

			const [existing] = await db
				.select({
					id: uploadRequest.id,
					requestedByUserId: uploadRequest.requestedByUserId,
					status: uploadRequest.status,
				})
				.from(uploadRequest)
				.where(eq(uploadRequest.id, parsedId.data))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Upload request not found.");
			}
			if (!isAdmin && existing.requestedByUserId !== userId) {
				setResponseStatus(403);
				throw new Error("Forbidden");
			}
			if (!isAdmin && existing.status !== "open") {
				setResponseStatus(409);
				throw new Error("Fulfilled requests cannot be modified.");
			}
		} else if (!isAdmin) {
			const openCount = await getUserOpenRequestCount(userId);
			if (openCount >= MAX_OPEN_REQUESTS_PER_USER) {
				setResponseStatus(429);
				throw new Error(
					`You can have at most ${MAX_OPEN_REQUESTS_PER_USER} open requests at a time.`,
				);
			}
		}

		const files = extractFormDataFiles(formData);
		validateImageFiles(files);

		return await uploadOptimizedImagesToR2(
			files,
			() => `requests/${userId}/${crypto.randomUUID()}.webp`,
		);
	});

const cleanupRequestImagesInput = z.object({
	keys: z.array(z.string().check(z.trim())),
});

export const cleanupRequestImages = createServerFn({ method: "POST" })
	.validator(cleanupRequestImagesInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { keys } }) => {
		const userId = context.auth.session.user.id;
		const safeKeys = keys.filter((k) => isOwnedRequestImageKey(userId, k));
		await deleteUnreferencedR2Keys(safeKeys);
		return { ok: true };
	});

const requestContentFields = {
	title: z.string().check(z.trim(), z.minLength(1, "Title is required")),
	artist: nullableTrimmedStringSchema,
	event: nullableTrimmedStringSchema,
	catalog: nullableTrimmedStringSchema,
	format: nullableTrimmedStringSchema,
	formatKind: z.enum(requestFormatKindEnum.enumValues),
	genre: nullableTrimmedStringSchema,
	infoLinks: z.array(infoLinkMutationInput),
	imageKeys: z.array(z.string().check(z.trim())),
	notes: nullableTrimmedStringSchema,
	isAnonymous: z._default(z.optional(z.boolean()), false),
};

export const createUploadRequestInput = z.object(requestContentFields);

export const updateUploadRequestInput = z.object({
	id: positiveIdSchema,
	...requestContentFields,
	fulfilledReleaseId: z.optional(z.nullable(positiveIdSchema)),
});

export const createUploadRequest = createServerFn({ method: "POST" })
	.validator(createUploadRequestInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const isAdmin = isAdminRole(context.auth.session.user.role);

		if (!isAdmin) {
			const openCount = await getUserOpenRequestCount(userId);
			if (openCount >= MAX_OPEN_REQUESTS_PER_USER) {
				setResponseStatus(429);
				throw new Error(
					`You can have at most ${MAX_OPEN_REQUESTS_PER_USER} open requests at a time.`,
				);
			}
		}

		const images = validateUserRequestImageKeys(userId, data.imageKeys);
		const infoLinks = normalizeInfoLinks(data.infoLinks);
		const meta = normalizeSharedReleaseMetadata(data);
		const now = new Date();

		const inserted = await db.transaction(async (tx) => {
			const [row] = await tx
				.insert(uploadRequest)
				.values({
					status: "open",
					requestedByUserId: userId,
					isAnonymous: data.isAnonymous,
					title: data.title,
					artist: meta.artist,
					event: meta.event,
					catalog: meta.catalog,
					format: meta.format,
					formatKind: data.formatKind,
					genre: meta.genre,
					infoLinks,
					images,
					notes: meta.notes,
					createdAt: now,
					updatedAt: now,
				})
				.returning({ id: uploadRequest.id, title: uploadRequest.title });

			await enqueuePendingSync(tx, [{ entityType: "upload_request", entityId: row.id }], now);
			return row;
		});

		dispatchPendingSyncWorkflow({
			source: "requests:create",
			entityType: "upload_request",
			entityId: inserted.id,
			label: inserted.title,
		});

		return inserted;
	});

export const updateUploadRequest = createServerFn({ method: "POST" })
	.validator(updateUploadRequestInput)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data }) => {
		const userId = context.auth.session.user.id;
		const isAdmin = isAdminRole(context.auth.session.user.role);

		const [existing] = await db
			.select({
				id: uploadRequest.id,
				requestedByUserId: uploadRequest.requestedByUserId,
				status: uploadRequest.status,
				title: uploadRequest.title,
				artist: uploadRequest.artist,
				event: uploadRequest.event,
				catalog: uploadRequest.catalog,
				genre: uploadRequest.genre,
				notes: uploadRequest.notes,
				images: uploadRequest.images,
				fulfilledReleaseId: uploadRequest.fulfilledReleaseId,
				fulfilledAt: uploadRequest.fulfilledAt,
			})
			.from(uploadRequest)
			.where(eq(uploadRequest.id, data.id))
			.limit(1);

		if (!existing) {
			setResponseStatus(404);
			throw new Error("Upload request not found.");
		}
		if (!isAdmin && existing.requestedByUserId !== userId) {
			setResponseStatus(403);
			throw new Error("You can only edit your own requests.");
		}
		if (!isAdmin && existing.status !== "open") {
			setResponseStatus(409);
			throw new Error("Fulfilled requests can no longer be edited.");
		}

		const images = validateUserRequestImageKeys(userId, data.imageKeys, existing.images);
		const infoLinks = normalizeInfoLinks(data.infoLinks);
		const meta = normalizeSharedReleaseMetadata(data);
		const now = new Date();

		let nextStatus = existing.status;
		let nextFulfilledReleaseId = existing.fulfilledReleaseId;
		let nextFulfilledAt = existing.fulfilledAt;
		let fulfilledReleaseInfo: {
			id: number;
			channel: string;
			title: string;
		} | null = null;

		if (isAdmin && data.fulfilledReleaseId !== undefined) {
			if (data.fulfilledReleaseId === null) {
				nextStatus = "open";
				nextFulfilledReleaseId = null;
				nextFulfilledAt = null;
			} else {
				const [release] = await db
					.select({
						id: sharedRelease.id,
						channel: sharedRelease.channel,
						title: sharedRelease.title,
					})
					.from(sharedRelease)
					.where(eq(sharedRelease.id, data.fulfilledReleaseId))
					.limit(1);

				if (!release) {
					setResponseStatus(400);
					throw new Error("Selected release does not exist.");
				}

				fulfilledReleaseInfo = release;
				nextStatus = "fulfilled";
				nextFulfilledReleaseId = release.id;
				nextFulfilledAt =
					existing.fulfilledReleaseId === release.id && existing.fulfilledAt
						? existing.fulfilledAt
						: now;
			}
		}

		const searchChanged =
			existing.title !== data.title ||
			(existing.artist ?? null) !== meta.artist ||
			(existing.event ?? null) !== meta.event ||
			(existing.catalog ?? null) !== meta.catalog ||
			(existing.genre ?? null) !== meta.genre ||
			(existing.notes ?? null) !== meta.notes;

		const updated = await db.transaction(async (tx) => {
			const [row] = await tx
				.update(uploadRequest)
				.set({
					status: nextStatus,
					fulfilledReleaseId: nextFulfilledReleaseId,
					fulfilledAt: nextFulfilledAt,
					isAnonymous: data.isAnonymous,
					title: data.title,
					artist: meta.artist,
					event: meta.event,
					catalog: meta.catalog,
					format: meta.format,
					formatKind: data.formatKind,
					genre: meta.genre,
					infoLinks,
					images,
					notes: meta.notes,
					updatedAt: now,
					...(searchChanged ? { searchVector: sql`''::tsvector` } : {}),
				})
				.where(
					and(
						eq(uploadRequest.id, data.id),
						...(isAdmin
							? []
							: [
									eq(uploadRequest.requestedByUserId, userId),
									eq(uploadRequest.status, "open"),
								]),
					),
				)
				.returning({
					id: uploadRequest.id,
					title: uploadRequest.title,
					status: uploadRequest.status,
				});

			if (!row) {
				setResponseStatus(409);
				throw new Error("Request was already fulfilled or removed.");
			}

			if (searchChanged) {
				await enqueuePendingSync(
					tx,
					[{ entityType: "upload_request", entityId: row.id }],
					now,
				);
			}

			let notified = false;
			if (
				existing.status === "open" &&
				nextStatus === "fulfilled" &&
				fulfilledReleaseInfo !== null &&
				existing.requestedByUserId &&
				existing.requestedByUserId !== userId
			) {
				notified = await createPersonalAccountNotification(tx, {
					userId: existing.requestedByUserId,
					kind: "upload_request_fulfilled",
					title: "Upload request fulfilled",
					body: `Your request "${row.title}" has been fulfilled.`,
					url: `/${fulfilledReleaseInfo.channel}?releaseId=${fulfilledReleaseInfo.id}`,
					payload: { channel: fulfilledReleaseInfo.channel },
					dedupeKey: `upload_request_fulfilled:${row.id}:${fulfilledReleaseInfo.id}`,
				});
			}

			return { ...row, notified };
		});

		const removedKeys = existing.images.filter((k) => !images.includes(k));
		if (removedKeys.length > 0) {
			await deleteUnreferencedR2Keys(removedKeys);
		}

		if (searchChanged) {
			dispatchPendingSyncWorkflow({
				source: "requests:update",
				entityType: "upload_request",
				entityId: updated.id,
				label: updated.title,
			});
		}

		if (updated.notified) {
			triggerPendingPushDispatch();
		}

		return {
			id: updated.id,
			title: updated.title,
			status: updated.status,
			syncQueued: searchChanged,
		};
	});

export const deleteUploadRequest = createServerFn({ method: "POST" })
	.validator(idInputSchema)
	.middleware([authMiddleware, loggingMiddleware])
	.handler(async ({ context, data: { id } }) => {
		const userId = context.auth.session.user.id;
		const isAdmin = isAdminRole(context.auth.session.user.role);

		const deleted = await db.transaction(async (tx) => {
			const [row] = await tx
				.delete(uploadRequest)
				.where(
					and(
						eq(uploadRequest.id, id),
						...(isAdmin
							? []
							: [
									eq(uploadRequest.requestedByUserId, userId),
									eq(uploadRequest.status, "open"),
								]),
					),
				)
				.returning({
					id: uploadRequest.id,
					images: uploadRequest.images,
				});

			if (row) {
				await deletePendingSync(tx, { entityType: "upload_request", entityId: id });
			}
			return row;
		});

		if (!deleted) {
			const [existing] = await db
				.select({
					id: uploadRequest.id,
					requestedByUserId: uploadRequest.requestedByUserId,
					status: uploadRequest.status,
				})
				.from(uploadRequest)
				.where(eq(uploadRequest.id, id))
				.limit(1);

			if (!existing) {
				setResponseStatus(404);
				throw new Error("Upload request not found.");
			}
			if (!isAdmin && existing.requestedByUserId !== userId) {
				setResponseStatus(403);
				throw new Error("You can only delete your own requests.");
			}
			setResponseStatus(409);
			throw new Error("Fulfilled requests can only be deleted by an admin.");
		}

		if (deleted.images.length > 0) {
			await deleteUnreferencedR2Keys(deleted.images);
		}

		return { ok: true };
	});
