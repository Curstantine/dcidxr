import { setResponseStatus } from "@tanstack/react-start/server";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import { changeLog, collectionCircle, missingDiscography } from "db/schema";

import { isManualMessageId, MANUAL_MESSAGE_ID_PREFIX } from "@/utils/links";

import { dbNoCache } from "@/db";

const KANA_DIGRAPHS: Record<string, string> = {
	きゃ: "kya",
	きゅ: "kyu",
	きょ: "kyo",
	しゃ: "sha",
	しゅ: "shu",
	しょ: "sho",
	ちゃ: "cha",
	ちゅ: "chu",
	ちょ: "cho",
	にゃ: "nya",
	にゅ: "nyu",
	にょ: "nyo",
	ひゃ: "hya",
	ひゅ: "hyu",
	ひょ: "hyo",
	みゃ: "mya",
	みゅ: "myu",
	みょ: "myo",
	りゃ: "rya",
	りゅ: "ryu",
	りょ: "ryo",
	ぎゃ: "gya",
	ぎゅ: "gyu",
	ぎょ: "gyo",
	じゃ: "ja",
	じゅ: "ju",
	じょ: "jo",
	びゃ: "bya",
	びゅ: "byu",
	びょ: "byo",
	ぴゃ: "pya",
	ぴゅ: "pyu",
	ぴょ: "pyo",
	ふぁ: "fa",
	ふぃ: "fi",
	ふぇ: "fe",
	ふぉ: "fo",
	てぃ: "ti",
	でぃ: "di",
	うぃ: "wi",
	うぇ: "we",
	うぉ: "wo",
	ゔぁ: "va",
	ゔぃ: "vi",
	ゔぇ: "ve",
	ゔぉ: "vo",
	しぇ: "she",
	ちぇ: "che",
	じぇ: "je",
	でゅ: "dyu",
	とぅ: "tu",
	どぅ: "du",
	つぁ: "tsa",
	つぃ: "tsi",
	つぇ: "tse",
	つぉ: "tso",
};

const KANA_MONOGRAPHS: Record<string, string> = {
	あ: "a",
	い: "i",
	う: "u",
	え: "e",
	お: "o",
	か: "ka",
	き: "ki",
	く: "ku",
	け: "ke",
	こ: "ko",
	さ: "sa",
	し: "shi",
	す: "su",
	せ: "se",
	そ: "so",
	た: "ta",
	ち: "chi",
	つ: "tsu",
	て: "te",
	と: "to",
	な: "na",
	に: "ni",
	ぬ: "nu",
	ね: "ne",
	の: "no",
	は: "ha",
	ひ: "hi",
	ふ: "fu",
	へ: "he",
	ほ: "ho",
	ま: "ma",
	み: "mi",
	む: "mu",
	め: "me",
	も: "mo",
	や: "ya",
	ゆ: "yu",
	よ: "yo",
	ら: "ra",
	り: "ri",
	る: "ru",
	れ: "re",
	ろ: "ro",
	わ: "wa",
	を: "wo",
	ん: "n",
	が: "ga",
	ぎ: "gi",
	ぐ: "gu",
	げ: "ge",
	ご: "go",
	ざ: "za",
	じ: "ji",
	ず: "zu",
	ぜ: "ze",
	ぞ: "zo",
	だ: "da",
	ぢ: "ji",
	づ: "zu",
	で: "de",
	ど: "do",
	ば: "ba",
	び: "bi",
	ぶ: "bu",
	べ: "be",
	ぼ: "bo",
	ぱ: "pa",
	ぴ: "pi",
	ぷ: "pu",
	ぺ: "pe",
	ぽ: "po",
	ぁ: "a",
	ぃ: "i",
	ぅ: "u",
	ぇ: "e",
	ぉ: "o",
	ゃ: "ya",
	ゅ: "yu",
	ょ: "yo",
	ヴ: "vu",
};

function toHiragana(input: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		// Katakana U+30A1..U+30F6 -> Hiragana U+3041..U+3096
		if (code >= 0x30a1 && code <= 0x30f6) {
			out += String.fromCharCode(code - 0x60);
		} else {
			out += input[i];
		}
	}
	return out;
}

function kanaToRomaji(text: string): string {
	const hira = toHiragana(text);
	let out = "";

	for (let i = 0; i < hira.length; i++) {
		const ch = hira[i];
		if (ch === "ー") continue;

		if (ch === "っ") {
			const nextPair = hira.slice(i + 1, i + 3);
			const nextRomaji = KANA_DIGRAPHS[nextPair] ?? KANA_MONOGRAPHS[hira[i + 1] ?? ""];
			if (nextRomaji && /^[a-z]/.test(nextRomaji)) {
				out += nextRomaji[0] === "c" ? "t" : nextRomaji[0];
			}
			continue;
		}

		const pair = hira.slice(i, i + 2);
		const digraph = KANA_DIGRAPHS[pair];
		if (digraph) {
			out += digraph;
			i += 1;
			continue;
		}

		const mono = KANA_MONOGRAPHS[ch];
		if (mono) {
			out += mono;
			continue;
		}

		out += ch;
	}

	return out;
}

function toSearchTextAndRomaji(input?: string | string[] | null): {
	text: string;
	romaji: string;
} {
	if (input === undefined || input === null) return { text: "", romaji: "" };

	const rawText = Array.isArray(input) ? input.filter((t) => t.length > 0).join(" ") : input;
	if (!rawText) return { text: "", romaji: "" };

	const romaji = kanaToRomaji(rawText);
	return {
		text: rawText,
		romaji: romaji !== rawText ? romaji : "",
	};
}

export function buildWeightedSearchVector({
	a,
	b,
	c,
}: {
	a?: string | string[] | null;
	b?: string | string[] | null;
	c?: string | string[] | null;
}): SQL {
	const parts: SQL[] = [];
	const pushWeight = (input: string | string[] | null | undefined, weight: "A" | "B" | "C") => {
		const { text, romaji } = toSearchTextAndRomaji(input);
		if (text) {
			parts.push(sql`setweight(to_tsvector('simple', ${text}), ${sql.raw(`'${weight}'`)})`);
		}
		if (romaji) {
			parts.push(sql`setweight(to_tsvector('simple', ${romaji}), ${sql.raw(`'${weight}'`)})`);
		}
	};

	pushWeight(a, "A");
	pushWeight(b, "B");
	pushWeight(c, "C");

	if (parts.length === 0) {
		return sql`''::tsvector`;
	}

	return sql.join(parts, sql` || `);
}

export function normalizeNullableText(value?: string | null): string | null {
	if (value === undefined || value === null) return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function resolveManualMessageId(
	inputMessageId?: string | null,
	existingMessageId?: string | null,
): string {
	const trimmed = normalizeNullableText(inputMessageId);
	if (trimmed) return trimmed;
	if (existingMessageId && isManualMessageId(existingMessageId)) return existingMessageId;
	return `${MANUAL_MESSAGE_ID_PREFIX}${crypto.randomUUID()}`;
}

type DbTx = Parameters<Parameters<typeof dbNoCache.transaction>[0]>[0];
type DbExecutor = typeof dbNoCache | DbTx;

export async function resolveCircleById(
	circleId: number,
	executor: DbExecutor = dbNoCache,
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
	album?: string | null;
	event?: string | null;
	catalog?: string | null;
	format?: string | null;
	genre?: string | null;
	notes?: string | null;
}) {
	const artist = normalizeNullableText(data.artist);
	const album = normalizeNullableText(data.album);
	const event = normalizeNullableText(data.event);
	const catalog = normalizeNullableText(data.catalog);
	const format = normalizeNullableText(data.format);
	const genre = normalizeNullableText(data.genre);
	const notes = normalizeNullableText(data.notes);
	const metaText = [artist, album, event, catalog, genre].filter(Boolean).join(" ");
	return { artist, album, event, catalog, format, genre, notes, metaText };
}
