import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	customType,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import { user } from "./schema.auth.ts";

export const circleStatusEnum = pgEnum("circle_status", ["missing", "incomplete", "complete"]);
export const entrySourceEnum = pgEnum("entry_source", ["discord", "web"]);
export const missingFormatEnum = pgEnum("missing_format", ["any", "lossless", "log100", "other"]);
export const shareChannelEnum = pgEnum("share_channel", ["misc", "ost", "upload"]);
export const shareFormatKindEnum = pgEnum("share_format_kind", ["lossless", "lossy", "other"]);
export const requestFormatKindEnum = pgEnum("request_format_kind", [
	"any",
	"lossless",
	"lossy",
	"other",
]);
export const uploadRequestStatusEnum = pgEnum("upload_request_status", ["open", "fulfilled"]);
export const shareLinkStatusEnum = pgEnum("share_link_status", [
	"unchecked",
	"alive",
	"partial",
	"dead",
	"unknown",
]);
export const submissionStatusEnum = pgEnum("submission_status", [
	"pending",
	"approved",
	"rejected",
]);
export const changeLogActionEnum = pgEnum("change_log_action", [
	"added",
	"retagged",
	"removed",
	"changed",
	"updated",
	"other",
]);
export const serverMetaKeyEnum = pgEnum("server_meta_key", [
	"last_crawled",
	"last_indexed",
	"last_missing_indexed",
	"last_misc_indexed",
	"last_ost_indexed",
	"last_upload_indexed",
	"last_misc_links_checked",
	"last_ost_links_checked",
	"last_upload_links_checked",
	"last_change_log_indexed",
	"status_announcement",
]);
export const syncEntityTypeEnum = pgEnum("sync_entity_type", [
	"collection_circle",
	"missing_discography",
	"change_log",
	"shared_release",
	"upload_request",
]);
export const notificationKindEnum = pgEnum("notification_kind", [
	"collection_release",
	"collection_status",
	"upload_request_fulfilled",
	"submission_reviewed",
]);

export type SharedLinkCheckStatus = "alive" | "dead" | "unknown";

export type SharedDownloadLink = {
	label: string | null;
	url: string;
	host: string;
	status?: SharedLinkCheckStatus;
	checkedAt?: string;
	reason?: string;
};

export type InfoLink = {
	label: string;
	url: string;
};

export type NotificationPayload = {
	circleName?: string;
	releaseNames?: string[];
	totalAdded?: number;
	status?: string;
	channel?: string;
	reviewNote?: string | null;
};

const sharedReleaseContentColumns = () => ({
	title: text("title").notNull(),
	event: text("event"),
	artist: text("artist"),
	catalog: text("catalog"),
	format: text("format"),
	formatKind: shareFormatKindEnum("format_kind").notNull().default("other"),
	genre: text("genre"),
	downloadLinks: jsonb("download_links")
		.$type<SharedDownloadLink[]>()
		.notNull()
		.default(sql`'[]'::jsonb`),
	infoLinks: jsonb("info_links")
		.$type<InfoLink[]>()
		.notNull()
		.default(sql`'[]'::jsonb`),
	images: text("images")
		.array()
		.notNull()
		.default(sql`ARRAY[]::text[]`),
	notes: text("notes"),
});

const tsvector = customType<{ data: string }>({
	dataType() {
		return "tsvector";
	},
});

export const collectionCircle = pgTable(
	"collection_circle",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		megaLinks: text("mega_links")
			.array()
			.notNull()
			.default(sql`ARRAY[]::text[]`),
		infoLinks: jsonb("info_links")
			.$type<InfoLink[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		status: circleStatusEnum("status").notNull().default("incomplete"),
		statusText: text("status_text").notNull().default("Missing releases"),
		source: entrySourceEnum("source").notNull().default("discord"),
		messageId: text("message_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		modifiedAt: timestamp("modified_at", { withTimezone: true }),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		index("collection_circles_lower_name_id_idx").on(sql`lower(${table.name})`, table.id),
		index("collection_circles_created_at_id_idx").on(table.createdAt, table.id),
		index("collection_circles_updated_at_id_idx").on(
			sql`COALESCE(${table.modifiedAt}, ${table.createdAt})`,
			table.id,
		),
		index("collection_circles_message_id_idx").on(table.messageId),
		index("collection_circles_search_vector_idx").using("gin", table.searchVector),
	],
);

export const collectionRelease = pgTable(
	"collection_release",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		megaLink: text("mega_link").notNull(),
		images: text("images")
			.array()
			.notNull()
			.default(sql`ARRAY[]::text[]`),
		circleId: integer("circle_id")
			.notNull()
			.references(() => collectionCircle.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("collection_releases_circle_id_id_idx").on(table.circleId, table.id),
		index("collection_releases_images_gin_idx").using("gin", table.images),
	],
);

export const collectionTrack = pgTable(
	"collection_track",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		circleId: integer("circle_id")
			.notNull()
			.references(() => collectionCircle.id, { onDelete: "cascade" }),
		releaseId: integer("release_id")
			.notNull()
			.references(() => collectionRelease.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("collection_tracks_circle_id_idx").on(table.circleId),
		index("collection_tracks_release_id_name_idx").on(table.releaseId, table.name),
	],
);

export const missingDiscography = pgTable(
	"missing_discography",
	{
		id: serial("id").primaryKey(),
		circleName: text("circle_name").notNull(),
		circleId: integer("circle_id").references(() => collectionCircle.id, {
			onDelete: "set null",
		}),
		source: entrySourceEnum("source").notNull().default("discord"),
		messageId: text("message_id"),
		messageIndex: integer("message_index").notNull().default(0),
		notes: text("notes"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		modifiedAt: timestamp("modified_at", { withTimezone: true }),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		uniqueIndex("missing_discographies_message_idx").on(table.messageId, table.messageIndex),
		index("missing_discographies_lower_name_id_idx").on(
			sql`lower(${table.circleName})`,
			table.id,
		),
		index("missing_discographies_created_at_id_idx").on(table.createdAt, table.id),
		index("missing_discographies_updated_at_id_idx").on(
			sql`COALESCE(${table.modifiedAt}, ${table.createdAt})`,
			table.id,
		),
		index("missing_discographies_unlinked_lower_name_idx")
			.on(sql`lower(btrim(${table.circleName}))`)
			.where(sql`${table.circleId} IS NULL`),
		index("missing_discographies_circle_id_idx").on(table.circleId),
		index("missing_discographies_search_vector_idx").using("gin", table.searchVector),
		check(
			"missing_discographies_discord_message_id_check",
			sql`${table.source} != 'discord' OR ${table.messageId} IS NOT NULL`,
		),
	],
);

export const missingRelease = pgTable(
	"missing_release",
	{
		id: serial("id").primaryKey(),
		discographyId: integer("discography_id")
			.notNull()
			.references(() => missingDiscography.id, { onDelete: "cascade" }),
		format: missingFormatEnum("format").notNull().default("any"),
		formatLabel: text("format_label").notNull(),
		content: text("content").notNull(),
		position: integer("position").notNull().default(0),
	},
	(table) => [
		index("missing_releases_discography_position_idx").on(table.discographyId, table.position),
		index("missing_releases_format_discography_idx").on(table.format, table.discographyId),
	],
);

export const sharedRelease = pgTable(
	"shared_release",
	{
		id: serial("id").primaryKey(),
		channel: shareChannelEnum("channel").notNull(),
		source: entrySourceEnum("source").notNull().default("discord"),
		messageId: text("message_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		authorName: text("author_name"),
		...sharedReleaseContentColumns(),
		linkStatus: shareLinkStatusEnum("link_status").notNull().default("unchecked"),
		modifiedAt: timestamp("modified_at", { withTimezone: true }),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		uniqueIndex("shared_releases_channel_message_idx").on(table.channel, table.messageId),
		index("shared_releases_channel_created_at_idx").on(
			table.channel,
			table.createdAt,
			table.id,
		),
		index("shared_releases_channel_format_created_at_idx").on(
			table.channel,
			table.formatKind,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("shared_releases_channel_lower_title_id_idx").on(
			table.channel,
			sql`lower(${table.title})`,
			table.id,
		),
		index("shared_releases_channel_format_lower_title_id_idx").on(
			table.channel,
			table.formatKind,
			sql`lower(${table.title})`,
			table.id,
		),
		index("shared_releases_channel_updated_at_id_idx").on(
			table.channel,
			sql`COALESCE(${table.modifiedAt}, ${table.createdAt})`,
			table.id,
		),
		index("shared_releases_channel_link_status_created_at_idx").on(
			table.channel,
			table.linkStatus,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("shared_releases_channel_link_status_lower_title_id_idx").on(
			table.channel,
			table.linkStatus,
			sql`lower(${table.title})`,
			table.id,
		),
		index("shared_releases_images_gin_idx").using("gin", table.images),
		index("shared_releases_search_vector_idx").using("gin", table.searchVector),
		index("shared_releases_author_channel_idx")
			.on(sql`lower(btrim(${table.authorName}))`, table.channel)
			.where(
				sql`${table.authorName} IS NOT NULL AND btrim(${table.authorName}) <> '' AND lower(btrim(${table.authorName})) <> 'anonymous'`,
			),
		check(
			"shared_releases_discord_message_id_check",
			sql`${table.source} != 'discord' OR ${table.messageId} IS NOT NULL`,
		),
	],
);

export const sharedReleaseSubmission = pgTable(
	"shared_release_submission",
	{
		id: serial("id").primaryKey(),
		channel: shareChannelEnum("channel").notNull(),
		status: submissionStatusEnum("status").notNull().default("pending"),
		submittedByUserId: text("submitted_by_user_id").references(() => user.id, {
			onDelete: "set null",
		}),
		isAnonymous: boolean("is_anonymous").notNull().default(false),
		...sharedReleaseContentColumns(),
		reviewedByUserId: text("reviewed_by_user_id").references(() => user.id, {
			onDelete: "set null",
		}),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		reviewNote: text("review_note"),
		approvedReleaseId: integer("approved_release_id").references(() => sharedRelease.id, {
			onDelete: "set null",
		}),
		requestId: integer("request_id").references(() => uploadRequest.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		index("shared_release_submissions_status_created_idx").on(
			table.status,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("shared_release_submissions_channel_status_created_idx").on(
			table.channel,
			table.status,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("shared_release_submissions_user_status_created_idx").on(
			table.submittedByUserId,
			table.status,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("shared_release_submissions_status_lower_title_idx").on(
			table.status,
			sql`lower(${table.title})`,
			table.id,
		),
		index("shared_release_submissions_lower_title_id_idx").on(
			sql`lower(${table.title})`,
			table.id,
		),
		index("shared_release_submissions_created_at_id_idx").on(table.createdAt, table.id),
		index("shared_release_submissions_updated_at_id_idx").on(table.updatedAt, table.id),
		index("shared_release_submissions_approved_release_idx").on(table.approvedReleaseId),
		index("shared_release_submissions_request_id_idx").on(table.requestId),
	],
);

export const uploadRequest = pgTable(
	"upload_request",
	{
		id: serial("id").primaryKey(),
		status: uploadRequestStatusEnum("status").notNull().default("open"),
		requestedByUserId: text("requested_by_user_id").references(() => user.id, {
			onDelete: "set null",
		}),
		isAnonymous: boolean("is_anonymous").notNull().default(false),
		title: text("title").notNull(),
		artist: text("artist"),
		event: text("event"),
		catalog: text("catalog"),
		format: text("format"),
		formatKind: requestFormatKindEnum("format_kind").notNull().default("any"),
		genre: text("genre"),
		infoLinks: jsonb("info_links")
			.$type<InfoLink[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		images: text("images")
			.array()
			.notNull()
			.default(sql`ARRAY[]::text[]`),
		notes: text("notes"),
		fulfilledReleaseId: integer("fulfilled_release_id").references(() => sharedRelease.id, {
			onDelete: "set null",
		}),
		fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		index("upload_requests_status_created_at_idx").on(
			table.status,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("upload_requests_status_lower_title_id_idx").on(
			table.status,
			sql`lower(${table.title})`,
			table.id,
		),
		index("upload_requests_format_created_at_idx").on(
			table.formatKind,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("upload_requests_created_at_id_idx").on(table.createdAt, table.id),
		index("upload_requests_updated_at_id_idx").on(table.updatedAt, table.id),
		index("upload_requests_lower_title_id_idx").on(sql`lower(${table.title})`, table.id),
		index("upload_requests_user_status_idx").on(table.requestedByUserId, table.status),
		index("upload_requests_fulfilled_release_idx").on(table.fulfilledReleaseId),
		index("upload_requests_images_gin_idx").using("gin", table.images),
		index("upload_requests_search_vector_idx").using("gin", table.searchVector),
	],
);

export const changeLog = pgTable(
	"change_log",
	{
		id: serial("id").primaryKey(),
		source: entrySourceEnum("source").notNull().default("discord"),
		messageId: text("message_id"),
		messageIndex: integer("message_index").notNull().default(0),
		collectionMessageId: text("collection_message_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		action: changeLogActionEnum("action").notNull().default("other"),
		circleName: text("circle_name"),
		circleId: integer("circle_id").references(() => collectionCircle.id, {
			onDelete: "set null",
		}),
		releases: text("releases")
			.array()
			.notNull()
			.default(sql`ARRAY[]::text[]`),
		previousFormat: text("previous_format"),
		notes: text("notes"),
		modifiedAt: timestamp("modified_at", { withTimezone: true }),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		uniqueIndex("change_logs_message_idx").on(table.messageId, table.messageIndex),
		index("change_logs_created_at_idx").on(table.createdAt, table.id),
		index("change_logs_action_created_at_idx").on(
			table.action,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("change_logs_action_lower_name_id_idx").on(
			table.action,
			sql`lower(${table.circleName})`,
			table.id,
		),
		index("change_logs_lower_name_id_idx").on(sql`lower(${table.circleName})`, table.id),
		index("change_logs_lower_name_desc_id_idx").on(
			sql`lower(${table.circleName}) DESC NULLS LAST`,
			table.id.desc(),
		),
		index("change_logs_updated_at_id_idx").on(
			sql`COALESCE(${table.modifiedAt}, ${table.createdAt})`,
			table.id,
		),
		index("change_logs_unlinked_lower_name_idx")
			.on(sql`lower(btrim(${table.circleName}))`)
			.where(sql`${table.circleId} IS NULL`),
		index("change_logs_unlinked_split_name_idx")
			.on(sql`lower(btrim(split_part(${table.circleName}, ' (', 1)))`)
			.where(sql`${table.circleId} IS NULL`),
		index("change_logs_circle_id_idx").on(table.circleId),
		index("change_logs_search_vector_idx").using("gin", table.searchVector),
		check(
			"change_logs_discord_message_id_check",
			sql`${table.source} != 'discord' OR ${table.messageId} IS NOT NULL`,
		),
	],
);

export const serverMeta = pgTable("server_meta", {
	key: serverMetaKeyEnum("key").primaryKey(),
	value: text("value").notNull(),
});

export const pendingSync = pgTable(
	"pending_sync",
	{
		entityType: syncEntityTypeEnum("entity_type").notNull(),
		entityId: integer("entity_id").notNull(),
		requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.entityType, table.entityId] }),
		index("pending_sync_requested_at_idx").on(table.requestedAt),
	],
);

export const statsCache = pgTable("stats_cache", {
	key: text("key").primaryKey(),
	payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
	computedAt: timestamp("computed_at", { withTimezone: true }).defaultNow().notNull(),
	refreshingUntil: timestamp("refreshing_until", { withTimezone: true }),
});

export const userFavoriteCircle = pgTable(
	"user_favorite_circle",
	{
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		circleId: integer("circle_id")
			.notNull()
			.references(() => collectionCircle.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.circleId] }),
		index("user_favorite_circles_circle_user_idx").on(table.circleId, table.userId),
		index("user_favorite_circles_user_created_idx").on(table.userId, table.createdAt.desc()),
	],
);

export const pushSubscription = pgTable(
	"push_subscription",
	{
		id: serial("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		endpoint: text("endpoint").notNull(),
		p256dh: text("p256dh").notNull(),
		auth: text("auth").notNull(),
		userAgent: text("user_agent"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
		consecutiveFailures: integer("consecutive_failures").notNull().default(0),
	},
	(table) => [
		uniqueIndex("push_subscriptions_endpoint_idx").on(table.endpoint),
		index("push_subscriptions_user_id_idx").on(table.userId),
	],
);

export const userNotificationPreference = pgTable("user_notification_preference", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	pushEnabled: boolean("push_enabled").notNull().default(true),
	collectionReleases: boolean("collection_releases").notNull().default(true),
	uploadRequestFulfilled: boolean("upload_request_fulfilled").notNull().default(true),
	submissionReviewed: boolean("submission_reviewed").notNull().default(true),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.defaultNow()
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

export const userNotification = pgTable(
	"user_notification",
	{
		id: serial("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		kind: notificationKindEnum("kind").notNull(),
		circleId: integer("circle_id").references(() => collectionCircle.id, {
			onDelete: "set null",
		}),
		title: text("title").notNull(),
		body: text("body").notNull(),
		url: text("url").notNull(),
		payload: jsonb("payload")
			.$type<NotificationPayload>()
			.notNull()
			.default(sql`'{}'::jsonb`),
		dedupeKey: text("dedupe_key"),
		readAt: timestamp("read_at", { withTimezone: true }),
		pushEnqueuedAt: timestamp("push_enqueued_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("user_notifications_user_created_idx").on(
			table.userId,
			table.createdAt.desc(),
			table.id.desc(),
		),
		index("user_notifications_user_unread_idx")
			.on(table.userId)
			.where(sql`${table.readAt} IS NULL`),
		uniqueIndex("user_notifications_user_dedupe_idx")
			.on(table.userId, table.dedupeKey)
			.where(sql`${table.dedupeKey} IS NOT NULL`),
		index("user_notifications_pending_push_idx")
			.on(table.createdAt)
			.where(sql`${table.pushEnqueuedAt} IS NULL`),
	],
);

export * from "./schema.auth.ts";
