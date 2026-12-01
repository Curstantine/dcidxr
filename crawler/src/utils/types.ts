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
