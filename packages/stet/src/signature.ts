const hmacKey = (secret: string, usage: 'sign' | 'verify') =>
	crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		[usage],
	)

/** `signature` is the base64 HMAC-SHA256 of the raw body. */
export async function verifySignature(secret: string, body: ArrayBuffer, signature: string | null) {
	if (!secret || !signature) {
		return false
	}
	let bytes: Uint8Array<ArrayBuffer>
	try {
		bytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0))
	} catch {
		return false
	}
	return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), bytes, body)
}
