import { wait } from "@jabascript/core";

import { resolveChannelId, resolveConfiguredGuildId } from "./discord.ts";
import { resolvePath, writeJsonFile } from "./files.ts";
import { formatError, withRetry } from "./index.ts";
import type {
	ChannelGroup,
	DiscordAttachment,
	DiscordExportPayload,
	DiscordMention,
	DiscordMessage,
} from "./types.ts";

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_USER_AGENT = "dcidxr-crawler (https://github.com/Curstantine/dcidxr, 1.0)";
const PAGE_LIMIT = 100;
const MAX_FETCH_ATTEMPTS = 5;

const MESSAGE_TYPE_NAMES: Record<number, string> = {
	0: "Default",
	1: "RecipientAdd",
	2: "RecipientRemove",
	3: "Call",
	4: "ChannelNameChange",
	5: "ChannelIconChange",
	6: "ChannelPinnedMessage",
	7: "UserJoin",
	19: "Reply",
	20: "ChatInputCommand",
	21: "ThreadStarterMessage",
	23: "ContextMenuCommand",
};

type DiscordApiUser = {
	id: string;
	username?: string;
	global_name?: string | null;
	bot?: boolean;
};

type DiscordApiAttachment = {
	id: string;
	url: string;
	filename?: string;
	size?: number;
};

type DiscordApiMessage = {
	id: string;
	type: number;
	timestamp: string;
	pinned?: boolean;
	content?: string;
	author?: DiscordApiUser;
	mentions?: DiscordApiUser[];
	attachments?: DiscordApiAttachment[];
	message_reference?: {
		message_id?: string;
	};
};

type DiscordApiChannel = {
	id: string;
	name?: string;
	guild_id?: string;
};

class DiscordHttpError extends Error {
	readonly status: number;
	readonly retryAfterMs: number | null;

	constructor(status: number, message: string, retryAfterMs: number | null = null) {
		super(message);
		this.name = "DiscordHttpError";
		this.status = status;
		this.retryAfterMs = retryAfterMs;
	}
}

function getDiscordBotToken(): string | undefined {
	const value = process.env.DISCORD_BOT_TOKEN?.trim();
	return value && value.length > 0 ? value : undefined;
}

export function hasDiscordBotToken(): boolean {
	return getDiscordBotToken() !== undefined;
}

function requireDiscordBotToken(): string {
	const token = getDiscordBotToken();
	if (!token) {
		throw new Error(
			"DISCORD_BOT_TOKEN is not set. Add it to crawler/.env.local or your environment.",
		);
	}
	return token;
}

function isRetryableDiscordError(error: unknown): boolean {
	if (error instanceof DiscordHttpError) {
		return error.status === 429 || error.status >= 500;
	}
	return true;
}

function parseRetryAfterMs(response: Response, bodyText: string): number {
	const headerValue = Number(response.headers.get("retry-after"));
	if (Number.isFinite(headerValue) && headerValue > 0) {
		return Math.ceil(headerValue * 1000) + 100;
	}

	try {
		const parsed = JSON.parse(bodyText) as { retry_after?: unknown };
		if (typeof parsed.retry_after === "number" && Number.isFinite(parsed.retry_after)) {
			return Math.ceil(parsed.retry_after * 1000) + 100;
		}
	} catch {
		// Fall through to default delay
	}

	return 1500;
}

async function discordRequest<T>(endpoint: string, token: string): Promise<T> {
	return await withRetry(
		async () => {
			const response = await fetch(`${DISCORD_API_BASE}${endpoint}`, {
				headers: {
					Authorization: `Bot ${token}`,
					"User-Agent": DISCORD_USER_AGENT,
				},
			});

			if (!response.ok) {
				const bodyText = await response.text().catch(() => "");
				if (response.status === 429) {
					const retryAfterMs = parseRetryAfterMs(response, bodyText);
					await wait(retryAfterMs);
					throw new DiscordHttpError(
						429,
						`Discord rate limit hit on ${endpoint}`,
						retryAfterMs,
					);
				}

				if (response.status === 401 || response.status === 403 || response.status === 404) {
					throw new DiscordHttpError(
						response.status,
						`Discord API error ${response.status} for ${endpoint}: ${bodyText || response.statusText}`,
					);
				}

				throw new DiscordHttpError(
					response.status,
					`Discord API error ${response.status} for ${endpoint}: ${bodyText || response.statusText}`,
				);
			}

			const remaining = response.headers.get("x-ratelimit-remaining");
			const resetAfter = Number(response.headers.get("x-ratelimit-reset-after"));
			if (remaining === "0" && Number.isFinite(resetAfter) && resetAfter > 0) {
				await wait(Math.ceil(resetAfter * 1000) + 50);
			}

			return (await response.json()) as T;
		},
		{
			maxAttempts: MAX_FETCH_ATTEMPTS,
			baseDelayMs: 1000,
			isRetryable: isRetryableDiscordError,
			onRetry: (error, nextAttempt, delayMs) => {
				if (error instanceof DiscordHttpError && error.status === 429) {
					console.warn(
						`[discord] Rate limited; retrying (attempt ${nextAttempt}/${MAX_FETCH_ATTEMPTS})...`,
					);
					return;
				}
				console.warn(
					`[discord] Request failed (${formatError(error)}); retrying in ${delayMs}ms (attempt ${nextAttempt}/${MAX_FETCH_ATTEMPTS})...`,
				);
			},
		},
	);
}

function mapMention(user: DiscordApiUser): DiscordMention {
	const name = user.username?.trim() || "";
	const nickname = user.global_name?.trim() || name;
	return {
		id: user.id,
		name,
		nickname,
	};
}

function resolveInlineMentions(content: string, mentions: DiscordMention[]): string {
	if (!content || mentions.length === 0) return content;

	const mentionMap = new Map<string, string>();
	for (const mention of mentions) {
		const id = typeof mention.id === "string" ? mention.id : "";
		const display =
			(typeof mention.nickname === "string" && mention.nickname.trim()) ||
			(typeof mention.name === "string" && mention.name.trim()) ||
			"";
		if (id && display) {
			mentionMap.set(id, `@${display}`);
		}
	}

	if (mentionMap.size === 0) return content;

	return content.replace(/<@!?(\d+)>/g, (full, userId: string) => mentionMap.get(userId) ?? full);
}

function mapAttachment(attachment: DiscordApiAttachment): DiscordAttachment {
	return {
		id: attachment.id,
		url: attachment.url,
		fileName: attachment.filename ?? "",
		fileSizeBytes: typeof attachment.size === "number" ? attachment.size : 0,
	};
}

function mapMessage(message: DiscordApiMessage): DiscordMessage {
	const mentions = Array.isArray(message.mentions) ? message.mentions.map(mapMention) : [];
	const attachments = Array.isArray(message.attachments)
		? message.attachments.map(mapAttachment)
		: [];
	const rawContent = typeof message.content === "string" ? message.content : "";

	return {
		id: message.id,
		type: MESSAGE_TYPE_NAMES[message.type] ?? String(message.type),
		timestamp: message.timestamp,
		isPinned: Boolean(message.pinned),
		content: resolveInlineMentions(rawContent, mentions),
		author: message.author
			? {
					id: message.author.id,
					name: message.author.username ?? "",
					nickname: message.author.global_name ?? message.author.username ?? "",
					isBot: Boolean(message.author.bot),
				}
			: undefined,
		mentions,
		attachments,
		reference: message.message_reference?.message_id
			? { messageId: message.message_reference.message_id }
			: undefined,
	};
}

export async function fetchChannelMessages(
	group: ChannelGroup,
	outputArg?: string,
	channelIdArg?: string,
): Promise<void> {
	const token = requireDiscordBotToken();
	const channelId = resolveChannelId(group, channelIdArg);
	const outputPath = resolvePath(outputArg, `dist/${group}/input.json`);

	console.log(`Fetching Discord channel ${channelId} (${group})...`);
	const channelInfo = await discordRequest<DiscordApiChannel>(`/channels/${channelId}`, token);
	const guildId = channelInfo.guild_id?.trim() || resolveConfiguredGuildId();

	const pages: DiscordApiMessage[][] = [];
	let before: string | undefined;
	let totalFetched = 0;

	while (true) {
		const query = before
			? `/channels/${channelId}/messages?limit=${PAGE_LIMIT}&before=${before}`
			: `/channels/${channelId}/messages?limit=${PAGE_LIMIT}`;
		const batch = await discordRequest<DiscordApiMessage[]>(query, token);
		if (batch.length === 0) break;

		pages.push(batch);
		totalFetched += batch.length;

		if (totalFetched % 1000 === 0 || batch.length < PAGE_LIMIT) {
			console.log(`[${group}] Fetched ${totalFetched} messages...`);
		}

		if (batch.length < PAGE_LIMIT) break;
		before = batch[batch.length - 1]?.id;
		if (!before) break;
	}

	// Discord returns newest-first; reverse so messages are chronological (oldest-first)
	const messages: DiscordMessage[] = [];
	for (let i = pages.length - 1; i >= 0; i -= 1) {
		const page = pages[i];
		for (let j = page.length - 1; j >= 0; j -= 1) {
			messages.push(mapMessage(page[j]));
		}
	}

	const payload: DiscordExportPayload & { exportedAt: string } = {
		guild: {
			id: guildId,
		},
		channel: {
			id: channelInfo.id || channelId,
			name: channelInfo.name ?? group,
		},
		exportedAt: new Date().toISOString(),
		messages,
	};

	await writeJsonFile(outputPath, payload);
	console.log(`Wrote ${messages.length} ${group} messages to ${outputPath}`);
}
