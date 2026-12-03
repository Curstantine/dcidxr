import { ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import type { ShareChannel } from "./types.ts";

type R2Config = {
	endpoint: string;
	accessKeyId: string;
	secretAccessKey: string;
	bucket: string;
};

function getEnvTrimmed(name: string): string | undefined {
	const value = process.env[name]?.trim();
	return value && value.length > 0 ? value : undefined;
}

function resolveR2Config(): { config: R2Config; missing: string[] } {
	const explicitEndpoint = getEnvTrimmed("R2_ENDPOINT");
	const accountId = getEnvTrimmed("R2_ACCOUNT_ID");
	const endpoint =
		explicitEndpoint ??
		(accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined);
	const accessKeyId = getEnvTrimmed("R2_ACCESS_KEY_ID");
	const secretAccessKey = getEnvTrimmed("R2_SECRET_ACCESS_KEY");
	const bucket = getEnvTrimmed("R2_BUCKET_NAME");

	const missing: string[] = [];
	if (!endpoint) missing.push("R2_ACCOUNT_ID (or R2_ENDPOINT)");
	if (!accessKeyId) missing.push("R2_ACCESS_KEY_ID");
	if (!secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
	if (!bucket) missing.push("R2_BUCKET_NAME");

	if (missing.length > 0 || !endpoint || !accessKeyId || !secretAccessKey || !bucket) {
		return {
			config: { endpoint: "", accessKeyId: "", secretAccessKey: "", bucket: "" },
			missing,
		};
	}

	return {
		config: { endpoint, accessKeyId, secretAccessKey, bucket },
		missing: [],
	};
}

export function buildImageR2Key(
	channel: ShareChannel,
	messageId: string,
	attachmentId: string,
): string {
	return `${channel}/${messageId}/${attachmentId}.webp`;
}

export function hasR2Config(): boolean {
	return resolveR2Config().missing.length === 0;
}

export function createR2Client(): { client: S3Client; bucket: string } {
	const { config, missing } = resolveR2Config();
	if (missing.length > 0) {
		throw new Error(`Missing required R2 environment variables: ${missing.join(", ")}`);
	}

	const client = new S3Client({
		region: "auto",
		endpoint: config.endpoint,
		credentials: {
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
	});

	return { client, bucket: config.bucket };
}

export async function listR2KeysByPrefix(
	client: S3Client,
	bucket: string,
	prefix: string,
): Promise<Set<string>> {
	const keys = new Set<string>();
	let continuationToken: string | undefined;

	do {
		const response = await client.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				Prefix: prefix,
				ContinuationToken: continuationToken,
			}),
		);

		for (const item of response.Contents ?? []) {
			if (item.Key) {
				keys.add(item.Key);
			}
		}

		continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
	} while (continuationToken);

	return keys;
}

export async function uploadR2Object(
	client: S3Client,
	bucket: string,
	key: string,
	body: Buffer,
	contentType: string,
): Promise<void> {
	await client.send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: key,
			Body: body,
			ContentType: contentType,
			CacheControl: "public, max-age=31536000, immutable",
		}),
	);
}
