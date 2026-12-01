import { sql } from "drizzle-orm";
import {
	customType,
	index,
	integer,
	pgEnum,
	pgTable,
	serial,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

export const circleStatusEnum = pgEnum("circle_status", ["missing", "incomplete", "complete"]);
export const missingFormatEnum = pgEnum("missing_format", ["any", "lossless", "log100", "other"]);
export const serverMetaKeyEnum = pgEnum("server_meta_key", [
	"last_crawled",
	"last_indexed",
	"last_missing_indexed",
]);

const tsvector = customType<{ data: string }>({
	dataType() {
		return "tsvector";
	},
});

export const circle = pgTable(
	"circle",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		megaLinks: text("mega_links")
			.array()
			.notNull()
			.default(sql`ARRAY[]::text[]`),
		status: circleStatusEnum("status").notNull().default("incomplete"),
		statusText: text("status_text").notNull().default("Missing releases"),
		missingLink: text("missing_link"),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		index("circles_name_idx").on(table.name),
		index("circles_search_vector_idx").using("gin", table.searchVector),
	],
);

export const release = pgTable(
	"release",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		sizeMb: integer("size_mb").notNull(),
		megaLink: text("mega_link").notNull(),
		circleId: integer("circle_id")
			.notNull()
			.references(() => circle.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("releases_name_idx").on(table.name),
		index("releases_circle_id_idx").on(table.circleId),
	],
);

export const track = pgTable(
	"track",
	{
		id: serial("id").primaryKey(),
		name: text("name").notNull(),
		circleId: integer("circle_id")
			.notNull()
			.references(() => circle.id, { onDelete: "cascade" }),
		releaseId: integer("release_id")
			.notNull()
			.references(() => release.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("tracks_circle_id_idx").on(table.circleId),
		index("tracks_release_id_idx").on(table.releaseId),
		index("tracks_release_id_name_idx").on(table.releaseId, table.name),
	],
);

export const missingDiscography = pgTable(
	"missing_discography",
	{
		id: serial("id").primaryKey(),
		circleName: text("circle_name").notNull(),
		circleId: integer("circle_id").references(() => circle.id, { onDelete: "set null" }),
		messageId: text("message_id").notNull(),
		messageIndex: integer("message_index").notNull().default(0),
		discordLink: text("discord_link").notNull(),
		notes: text("notes"),
		searchVector: tsvector("search_vector")
			.notNull()
			.default(sql`''::tsvector`),
	},
	(table) => [
		uniqueIndex("missing_discographies_message_idx").on(table.messageId, table.messageIndex),
		index("missing_discographies_circle_name_idx").on(table.circleName),
		index("missing_discographies_circle_id_idx").on(table.circleId),
		index("missing_discographies_search_vector_idx").using("gin", table.searchVector),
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
		index("missing_releases_discography_id_idx").on(table.discographyId),
		index("missing_releases_format_idx").on(table.format),
		index("missing_releases_content_idx").on(table.content),
	],
);

export const serverMeta = pgTable("server_meta", {
	key: serverMetaKeyEnum("key").primaryKey(),
	value: text("value").notNull(),
});

export * from "./schema.auth.ts";
