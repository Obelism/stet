const ENCODER = new TextEncoder()
/** A stranger sends the list */
const MAX_SIGNATURES = 10
const TOLERANCE_S = 5 * 60

type Bytes = Uint8Array<ArrayBuffer>

/** Every one that is set is tried, so a secret can be replaced without refused webhooks. */
type Secret = () => string | (string | undefined)[]

export type HmacOptions = {
	secret: Secret
	/** The request header that holds the signature. */
	header: string
	encoding?: 'base64' | 'base64url' | 'hex'
	hash?: 'SHA-256' | 'SHA-1'
	/** Comes before the signature in the header, such as `sha256=`. */
	prefix?: string
}

/** Only `true` accepts the request. */
export type WebhookVerify = (
	body: string,
	request: Pick<Request, 'method' | 'url' | 'headers'>,
) => boolean | Promise<boolean>

function setSecrets(secret: Secret) {
	let warned = false
	return () => {
		const secrets = [secret()].flat().filter((value): value is string => !!value)
		if (!secrets.length && !warned) {
			// Once: a stranger can't fill the log
			warned = true
			console.error({ message: 'webhook refused: its secret is not set or empty' })
		}
		return secrets
	}
}

const fromBinary = (binary: string) =>
	Uint8Array.from(binary, (character) => character.charCodeAt(0))

/** Nothing if the text is not in this encoding. */
function decode(text: string, encoding: NonNullable<HmacOptions['encoding']>) {
	if (encoding === 'hex') {
		return /^(?:[\da-f]{2})+$/i.test(text)
			? Uint8Array.from(text.match(/../g)!, (byte) => parseInt(byte, 16))
			: undefined
	}
	const url = encoding === 'base64url'
	if (url && /[+/]/.test(text)) {
		return
	}
	try {
		return fromBinary(atob(url ? text.replaceAll('-', '+').replaceAll('_', '/') : text))
	} catch {
		return
	}
}

async function matches(
	keys: Bytes[],
	hash: NonNullable<HmacOptions['hash']>,
	signatures: Bytes[],
	data: BufferSource,
) {
	for (const raw of keys) {
		const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash }, false, ['verify'])
		for (const signature of signatures) {
			if (await crypto.subtle.verify('HMAC', key, signature, data)) {
				return true
			}
		}
	}
	return false
}

/** Checks the HMAC of the raw body that a header holds. */
export function hmacVerifier(options: HmacOptions) {
	const { header, encoding = 'base64', hash = 'SHA-256', prefix = '' } = options
	const secrets = setSecrets(options.secret)
	return async (body: ArrayBuffer, headers: Headers) => {
		const keys = secrets().map((secret) => ENCODER.encode(secret))
		const value = headers.get(header)
		if (!value?.startsWith(prefix)) {
			return false
		}
		const signature = decode(value.slice(prefix.length), encoding)
		return !!signature && matches(keys, hash, [signature], body)
	}
}

/** The symmetric `v1` signatures of https://www.standardwebhooks.com */
export function standardWebhooks(options: { secret: Secret }): WebhookVerify {
	const secrets = setSecrets(options.secret)
	let warned = false
	const keyOf = (secret: string) => {
		const key = decode(secret.replace(/^whsec_/, ''), 'base64')
		if (key?.length) {
			return [key]
		}
		if (!warned) {
			warned = true
			console.error({ message: 'webhook secret ignored: it holds no base64 key' })
		}
		return []
	}
	return async (body, { headers }) => {
		const keys = secrets().flatMap(keyOf)
		const id = headers.get('webhook-id')
		const timestamp = headers.get('webhook-timestamp') ?? ''
		if (
			!id ||
			!/^\d+$/.test(timestamp) ||
			Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > TOLERANCE_S
		) {
			return false
		}
		const signatures = (headers.get('webhook-signature') ?? '')
			.split(' ')
			.filter((entry) => entry.startsWith('v1,'))
			.slice(0, MAX_SIGNATURES)
			.flatMap((entry) => decode(entry.slice(3), 'base64') ?? [])
		return matches(keys, 'SHA-256', signatures, ENCODER.encode(`${id}.${timestamp}.${body}`))
	}
}
