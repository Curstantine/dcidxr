import type {
	changeLogActionEnum,
	circleStatusEnum,
	missingFormatEnum,
	shareChannelEnum,
	shareFormatKindEnum,
} from "db/schema";

export type DbCircleStatus = (typeof circleStatusEnum.enumValues)[number];
export type MissingFormat = (typeof missingFormatEnum.enumValues)[number];
export type ShareChannel = (typeof shareChannelEnum.enumValues)[number];
export type ShareFormatKind = (typeof shareFormatKindEnum.enumValues)[number];
export type ChangeLogAction = (typeof changeLogActionEnum.enumValues)[number];

export type GroupBase = {
	circle: string;
	links: string[];
	messageId: string | null;
	missingMessageId: string | null;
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

export type ChannelGroup = "collections" | "missing" | "misc" | "ost" | "upload" | "change-log";

export type CrawledGroup = GroupBase & {
	releases: Release[];
	errors: string[];
};

export type CrawlInputPayload = TransformOutputPayload;

export type CrawlOutputPayload = {
	groups: CrawledGroup[];
};

export type PushInputPayload = CrawlOutputPayload;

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
	releases: MissingReleaseEntry[];
	notes: string | null;
};

export type MissingTransformOutputPayload = {
	guildId: string;
	channelId: string;
	discographies: MissingDiscographyEntry[];
};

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

export type DiscordAttachment = {
	id?: unknown;
	url?: unknown;
	fileName?: unknown;
	fileSizeBytes?: unknown;
};

export type DiscordMessage = {
	id?: unknown;
	type?: unknown;
	timestamp?: unknown;
	isPinned?: unknown;
	content?: unknown;
	author?: DiscordAuthor;
	mentions?: DiscordMention[];
	attachments?: DiscordAttachment[];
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

export type SharedAttachmentSource = {
	id: string;
	url: string;
	fileName: string;
	fileSizeBytes: number;
};

export type SharedReleaseEntry = {
	messageId: string;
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
	attachments: SharedAttachmentSource[];
	notes: string | null;
};

export type DownloadedImageRecord = {
	key: string;
	messageId: string;
	attachmentId: string;
	localPath: string;
	sizeBytes: number;
	originalSizeBytes: number;
};

export type ImageDownloadErrorRecord = {
	key: string;
	messageId: string;
	attachmentId: string;
	url: string;
	reason: string;
	status?: number;
};

export type SharingImageManifestPayload = {
	channel: ShareChannel;
	images: Record<string, DownloadedImageRecord>;
	errors: Record<string, ImageDownloadErrorRecord>;
};

export type SharingImagesIndexPayload = {
	channel: ShareChannel;
	imagesByMessageId: Record<string, string[]>;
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
	collectionMessageId: string | null;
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
