export type Message = {
	content?: unknown;
};

export type TransformInputPayload = {
	messages?: unknown;
};

export type GroupBase = {
	circle: string;
	links: string[];
	missingLink: string | null;
	status: string | null;
	statusMeta: string | null;
};

export type TransformOutputPayload = {
	groups: GroupBase[];
};

export type ReleaseFile = {
	name: string;
	sizeBytes: number;
};

export type Release = {
	name: string;
	link: string;
	directory: boolean;
	sizeBytes: number;
	files: ReleaseFile[];
};

export type FetchGroup = GroupBase & {
	releases: Release[];
	errors: string[];
};

export type FetchInputPayload = TransformOutputPayload;

export type FetchOutputPayload = {
	groups: FetchGroup[];
};

export type SyncInputPayload = FetchOutputPayload;

export type DbCircleStatus = "missing" | "incomplete" | "complete";

export type MissingFormat = "any" | "lossless" | "log100" | "other";

export type MissingMessage = {
	id?: unknown;
	isPinned?: unknown;
	content?: unknown;
};

export type MissingTransformInputPayload = {
	guild?: { id?: unknown };
	channel?: { id?: unknown };
	messages?: unknown;
};

export type MissingReleaseEntry = {
	format: MissingFormat;
	formatLabel: string;
	content: string;
	position: number;
};

export type MissingDiscographyEntry = {
	circleName: string;
	messageId: string;
	messageIndex: number;
	messageIds: string[];
	discordLink: string;
	releases: MissingReleaseEntry[];
	notes: string | null;
};

export type MissingTransformOutputPayload = {
	guildId: string;
	channelId: string;
	discographies: MissingDiscographyEntry[];
};

export type ShareChannel = "misc" | "ost" | "upload";

export type ShareFormatKind = "lossless" | "lossy" | "other";

export type ChangeLogAction = "added" | "retagged" | "removed" | "changed" | "updated" | "other";

export type DiscordAuthor = {
	id?: unknown;
	name?: unknown;
	nickname?: unknown;
	isBot?: unknown;
};

export type DiscordMention = {
	id?: unknown;
	name?: unknown;
	nickname?: unknown;
};

export type DiscordMessage = {
	id?: unknown;
	type?: unknown;
	timestamp?: unknown;
	isPinned?: unknown;
	content?: unknown;
	author?: DiscordAuthor;
	mentions?: DiscordMention[];
	reference?: { messageId?: unknown };
};

export type DiscordExportPayload = {
	guild?: { id?: unknown };
	channel?: { id?: unknown; name?: unknown };
	messages?: unknown;
};

export type SharedDownloadLinkEntry = {
	label: string | null;
	url: string;
	host: string;
};

export type SharedInfoLinkEntry = {
	label: string;
	url: string;
};

export type SharedReleaseEntry = {
	messageId: string;
	discordLink: string;
	postedAt: string;
	authorName: string | null;
	title: string;
	event: string | null;
	artist: string | null;
	album: string | null;
	catalog: string | null;
	format: string | null;
	formatKind: ShareFormatKind;
	genre: string | null;
	downloadLinks: SharedDownloadLinkEntry[];
	infoLinks: SharedInfoLinkEntry[];
	notes: string | null;
};

export type SharingTransformOutputPayload = {
	channel: ShareChannel;
	guildId: string;
	channelId: string;
	releases: SharedReleaseEntry[];
};

export type ChangeLogEntryItem = {
	messageId: string;
	messageIndex: number;
	discordLink: string;
	collectionLink: string | null;
	postedAt: string;
	action: ChangeLogAction;
	circleName: string | null;
	releases: string[];
	previousFormat: string | null;
	notes: string | null;
};

export type ChangeLogTransformOutputPayload = {
	guildId: string;
	channelId: string;
	entries: ChangeLogEntryItem[];
};
