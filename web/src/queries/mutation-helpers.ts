import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq, isNull, sql } from "drizzle-orm";

import { changeLog, collectionCircle, missingDiscography } from "db/schema";

import { db, type DbExecutor, type DbTx } from "@/db";

export function normalizeNullableText(value?: string | null): string | null {
	if (value === undefined || value === null) return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export async function resolveCircleById(
	circleId: number,
	executor: DbExecutor = db,
): Promise<{ id: number; name: string }> {
	const [circle] = await executor
		.select({ id: collectionCircle.id, name: collectionCircle.name })
		.from(collectionCircle)
		.where(eq(collectionCircle.id, circleId))
		.limit(1);

	if (!circle) {
		setResponseStatus(400);
		throw new Error("Selected circle does not exist.");
	}

	return circle;
}

export async function linkUnlinkedCircleReferences(
	tx: DbTx,
	circleId: number,
	circleName: string,
): Promise<void> {
	const lowerName = circleName.trim().toLowerCase();
	if (!lowerName) return;

	await tx
		.update(missingDiscography)
		.set({ circleId })
		.where(
			and(
				isNull(missingDiscography.circleId),
				sql`lower(btrim(${missingDiscography.circleName})) = ${lowerName}`,
			),
		);

	await tx
		.update(changeLog)
		.set({ circleId })
		.where(
			and(
				isNull(changeLog.circleId),
				sql`(lower(btrim(${changeLog.circleName})) = ${lowerName} OR lower(btrim(split_part(${changeLog.circleName}, ' (', 1))) = ${lowerName})`,
			),
		);
}

function getPgErrorCode(error: unknown): string | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
		const record = current as { code?: unknown; cause?: unknown };
		if (typeof record.code === "string") return record.code;
		current = record.cause;
	}
	return undefined;
}

export function rethrowDbConstraintError(error: unknown, conflictMessage: string): never {
	const code = getPgErrorCode(error);
	if (code === "23505") {
		setResponseStatus(409);
		throw new Error(conflictMessage);
	}
	if (code === "23503") {
		setResponseStatus(400);
		throw new Error("Referenced record does not exist.");
	}
	if (code === "22P02") {
		setResponseStatus(400);
		throw new Error("Invalid input format.");
	}
	throw error;
}

export function parseCreatedAt(raw?: string): Date {
	if (!raw || raw.trim().length === 0) return new Date();
	const parsed = new Date(raw);
	if (Number.isNaN(parsed.getTime())) {
		setResponseStatus(400);
		throw new Error("Invalid created date.");
	}
	return parsed;
}

export function normalizeSharedReleaseMetadata(data: {
	artist?: string | null;
	event?: string | null;
	catalog?: string | null;
	format?: string | null;
	genre?: string | null;
	notes?: string | null;
}) {
	const artist = normalizeNullableText(data.artist);
	const event = normalizeNullableText(data.event);
	const catalog = normalizeNullableText(data.catalog);
	const format = normalizeNullableText(data.format);
	const genre = normalizeNullableText(data.genre);
	const notes = normalizeNullableText(data.notes);
	return { artist, event, catalog, format, genre, notes };
}

type SearchableReleaseFields = {
	title: string;
	artist?: string | null;
	event?: string | null;
	catalog?: string | null;
	genre?: string | null;
	notes?: string | null;
};

export function hasSharedReleaseSearchChanged(
	existing: SearchableReleaseFields,
	next: SearchableReleaseFields,
): boolean {
	return (
		existing.title !== next.title ||
		(existing.artist ?? null) !== (next.artist ?? null) ||
		(existing.event ?? null) !== (next.event ?? null) ||
		(existing.catalog ?? null) !== (next.catalog ?? null) ||
		(existing.genre ?? null) !== (next.genre ?? null) ||
		(existing.notes ?? null) !== (next.notes ?? null)
	);
}
