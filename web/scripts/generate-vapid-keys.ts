function toBase64Url(bytes: Uint8Array): string {
	return Buffer.from(bytes)
		.toString("base64")
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function main() {
	const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	]);

	const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
	const jwkPrivate = await crypto.subtle.exportKey("jwk", keyPair.privateKey);

	if (!jwkPrivate.d) {
		throw new Error("Failed to export private VAPID key scalar.");
	}

	console.log(`VAPID_PUBLIC_KEY=${toBase64Url(rawPublic)}`);
	console.log(`VAPID_PRIVATE_KEY=${jwkPrivate.d}`);
	console.log(`VAPID_SUBJECT=https://corrupt.zip`);
}

await main();

export {};
