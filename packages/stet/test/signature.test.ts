import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import * as stet from '../src/index.ts'
import {
	hmacVerifier,
	standardWebhooks,
	type HmacOptions,
	type WebhookVerify,
} from '../src/signature.ts'
import { createWebhook } from '../src/webhook.ts'
import { env } from './cloudflare-workers.ts'

const enqueue = vi.fn(async () => {})
let logged: ReturnType<typeof vi.spyOn>

beforeEach(() => {
	enqueue.mockClear()
	env.REVALIDATOR = { getByName: () => ({ enqueue }) }
	logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	logged.mockRestore()
	vi.useRealTimers()
})

const NOT_SET = { message: 'webhook refused: its secret is not set or empty' }

const post = (body: string, headers: Record<string, string> = {}) =>
	new Request('https://shop.test/webhook', { method: 'POST', body, headers })

const mac = (secret: string | Buffer, data: string, hash = 'sha256') =>
	createHmac(hash, secret).update(data)

const check = (options: Omit<HmacOptions, 'header'>, body: string, value?: string) =>
	hmacVerifier({ header: 'x-signature', ...options })({
		body: new TextEncoder().encode(body).buffer,
		request: new Request('https://a.test/', {
			headers: value === undefined ? {} : { 'x-signature': value },
		}),
	})

describe('HMAC of the body', () => {
	it('accepts the published vector of GitHub', async () => {
		const options = {
			secret: () => "It's a Secret to Everybody",
			encoding: 'hex',
			prefix: 'sha256=',
		} as const
		const value = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'
		expect(await check(options, 'Hello, World!', value)).toBe(true)
		expect(await check(options, 'Hello, World?', value)).toBe(false)
		// Without the prefix
		expect(await check(options, 'Hello, World!', value.slice(7))).toBe(false)
	})

	it.each(['base64', 'base64url', 'hex'] as const)('reads %s', async (encoding) => {
		const options = { secret: () => 's', encoding }
		// A body whose MAC tells base64 and base64url apart
		let body = 0
		while (!/(?=.*\+)(?=.*\/)/.test(mac('s', String(body)).digest('base64'))) {
			body++
		}
		const value = mac('s', String(body)).digest(encoding)
		expect(await check(options, String(body), value)).toBe(true)
		const other = encoding === 'base64' ? 'base64url' : 'base64'
		expect(await check(options, String(body), mac('s', String(body)).digest(other))).toBe(false)
	})

	it('can use SHA-1', async () => {
		const value = mac('s', '{}', 'sha1').digest('hex')
		expect(await check({ secret: () => 's', encoding: 'hex', hash: 'SHA-1' }, '{}', value)).toBe(
			true,
		)
		expect(await check({ secret: () => 's', encoding: 'hex' }, '{}', value)).toBe(false)
	})

	const right = mac('s', '{}').digest('hex')
	it.each([
		['wrong', mac('other', '{}').digest('hex')],
		['missing', undefined],
		['empty', ''],
		['malformed', 'z'.repeat(64)],
		['truncated', right.slice(0, -2)],
		['of odd length', right.slice(0, -1)],
		['repeated', `${right}, ${right}`],
	])('refuses a signature that is %s', async (_, value) => {
		expect(await check({ secret: () => 's', encoding: 'hex' }, '{}', value)).toBe(false)
	})

	it.each(['base64', 'base64url'] as const)('refuses what is no %s', async (encoding) => {
		expect(await check({ secret: () => 's', encoding }, '{}', '!!!!')).toBe(false)
	})
})

// https://docs.svix.com/receiving/verifying-payloads/how-manual
const SVIX = {
	secret: 'whsec_plJ3nmyCDGBKInavdOK15jsl',
	id: 'msg_loFOjxBNrRLzqYUf',
	time: 1731705121,
	body: '{"event_type":"ping","data":{"success":true}}',
	signature: 'rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
}

describe('standardWebhooks', () => {
	const key = Buffer.from(SVIX.secret.slice(6), 'base64')
	const sign = (timestamp: string | number, signingKey = key) =>
		mac(signingKey, `${SVIX.id}.${timestamp}.${SVIX.body}`).digest('base64')
	const ask = (
		headers: Record<string, string | undefined> = {},
		secret: () => string | (string | undefined)[] = () => SVIX.secret,
	) => {
		const all = {
			'webhook-id': SVIX.id,
			'webhook-timestamp': String(SVIX.time),
			'webhook-signature': `v1,${SVIX.signature}`,
			...headers,
		}
		const set = Object.entries(all).filter((entry): entry is [string, string] => !!entry[1])
		return standardWebhooks({ secret })(SVIX.body, post('', Object.fromEntries(set)))
	}
	beforeEach(() => {
		vi.useFakeTimers({ now: SVIX.time * 1000 })
	})

	it('accepts the published vector', async () => {
		expect(await ask()).toBe(true)
		expect(await ask({}, () => SVIX.secret.slice(6))).toBe(true)
	})

	it.each([-300, 300])('accepts a time %i seconds away', async (offset) => {
		vi.setSystemTime((SVIX.time + offset) * 1000)
		expect(await ask()).toBe(true)
	})

	it.each([-301, 301])('refuses a time %i seconds away', async (offset) => {
		vi.setSystemTime((SVIX.time + offset) * 1000)
		expect(await ask()).toBe(false)
	})

	it.each([`${SVIX.time}.0`, `+${SVIX.time}`, '0x673742e1', '1.731705121e9', 'soon'])(
		'refuses the timestamp %s, signed as it is',
		async (timestamp) => {
			const headers = {
				'webhook-timestamp': timestamp,
				'webhook-signature': `v1,${sign(timestamp)}`,
			}
			expect(await ask(headers)).toBe(false)
		},
	)

	it.each(['webhook-id', 'webhook-timestamp', 'webhook-signature'])(
		'refuses without %s',
		async (name) => {
			expect(await ask({ [name]: undefined })).toBe(false)
		},
	)

	it.each([
		['wrong', `v1,${sign(1)}`],
		['empty', 'v1,'],
		['malformed', 'v1,!!!!'],
		['truncated', `v1,${SVIX.signature.slice(0, -4)}`],
		['of another version', `v1a,${SVIX.signature} v2a,${SVIX.signature}`],
		['without a version', SVIX.signature],
	])('refuses a signature that is %s', async (_, value) => {
		expect(await ask({ 'webhook-signature': value })).toBe(false)
	})

	it('tries the first 10 v1 signatures of a list', async () => {
		const list = (wrong: number) =>
			['v1a,x v2a,y', ...Array<string>(wrong).fill(`v1,${sign(1)}`), `v1,${SVIX.signature}`].join(
				' ',
			)
		expect(await ask({ 'webhook-signature': list(9) })).toBe(true)
		expect(await ask({ 'webhook-signature': list(10) })).toBe(false)
	})

	it.each(['whsec_not base64!', 'whsec_', 'a-b_'])(
		'refuses the secret %s and says so once',
		async (secret) => {
			const verify = standardWebhooks({ secret: () => secret })
			expect(await verify(SVIX.body, post(''))).toBe(false)
			expect(await verify(SVIX.body, post(''))).toBe(false)
			expect(logged.mock.calls).toEqual([
				[{ message: 'webhook secret ignored: it holds no base64 key' }],
			])
		},
	)

	it('tries the next secret when one is no base64', async () => {
		expect(await ask({}, () => ['!', SVIX.secret])).toBe(true)
	})

	it('works with createWebhook', async () => {
		const hook = createWebhook({
			verify: standardWebhooks({ secret: () => SVIX.secret }),
			tags: () => ['a'],
		})
		const request = post(SVIX.body, {
			'webhook-id': SVIX.id,
			'webhook-timestamp': String(SVIX.time),
			'webhook-signature': `v1,${SVIX.signature}`,
		})
		expect((await hook(request)).status).toBe(202)
		expect(enqueue).toHaveBeenCalledWith(['a'])
	})
})

describe('several secrets', () => {
	const kinds = {
		hmac: (secret: () => (string | undefined)[]) => ({
			verifier: createWebhook({ secret, header: 'x-signature', tags: () => ['a'] }),
			request: (key: string) => post('{}', { 'x-signature': mac(key, '{}').digest('base64') }),
		}),
		standardWebhooks: (secret: () => (string | undefined)[]) => ({
			verifier: createWebhook({ verify: standardWebhooks({ secret }), tags: () => ['a'] }),
			request: (key: string) => {
				const timestamp = Math.floor(Date.now() / 1000)
				const signature = mac(Buffer.from(key, 'base64'), `1.${timestamp}.{}`).digest('base64')
				return post('{}', {
					'webhook-id': '1',
					'webhook-timestamp': String(timestamp),
					'webhook-signature': `v1,${signature}`,
				})
			},
		}),
	}

	describe.each(Object.entries(kinds))('%s', (_, kind) => {
		it('accepts the old and the new one', async () => {
			const { verifier, request } = kind(() => ['bmV3', 'b2xk'])
			expect((await verifier(request('bmV3'))).status).toBe(202)
			expect((await verifier(request('b2xk'))).status).toBe(202)
			expect((await verifier(request('bm8='))).status).toBe(401)
		})

		it('skips what is not set', async () => {
			const { verifier, request } = kind(() => [undefined, '', 'bmV3'])
			expect((await verifier(request('bmV3'))).status).toBe(202)
			expect(logged).not.toHaveBeenCalled()
		})

		it.each([[[]], [['']], [[undefined]]])('refuses with %o, and says why once', async (list) => {
			const { verifier, request } = kind(() => list)
			expect((await verifier(request('bmV3'))).status).toBe(401)
			expect((await verifier(request('bmV3'))).status).toBe(401)
			expect(logged.mock.calls).toEqual([[NOT_SET]])
		})
	})
})

describe('own verify', () => {
	const hook = (verify: WebhookVerify, tags: (payload: unknown) => string[] = () => ['a']) =>
		createWebhook({ verify, tags })

	it('gets the text that is parsed, and the request', async () => {
		const verify = vi.fn<WebhookVerify>(async () => true)
		const tags = vi.fn(() => ['a'])
		expect((await hook(verify, tags)(post('{"a":"é"}', { 'x-topic': 'items' }))).status).toBe(202)
		const [body, request] = verify.mock.calls[0]!
		expect(body).toBe('{"a":"é"}')
		expect(request.method).toBe('POST')
		expect(request.url).toBe('https://shop.test/webhook')
		expect(request.headers.get('x-topic')).toBe('items')
		expect(tags).toHaveBeenCalledWith({ a: 'é' }, request.headers)
	})

	it.each([false, 'true', 1, {}, { valid: false }, undefined])('refuses %o', async (answer) => {
		expect((await hook(() => answer as boolean)(post('{}'))).status).toBe(401)
		expect((await hook(async () => answer as boolean)(post('{}'))).status).toBe(401)
		expect(enqueue).not.toHaveBeenCalled()
		expect(logged).not.toHaveBeenCalled()
	})

	it.each([
		[
			'throws',
			(body: string): boolean => {
				throw new Error(`bad\n    at ${body}`)
			},
		],
		[
			'rejects',
			async (body: string): Promise<boolean> => {
				throw new Error(`bad ${body}`)
			},
		],
	])('refuses when it %s, and logs once without the message', async (_, verify) => {
		const webhook = hook(verify)
		expect((await webhook(post('private'))).status).toBe(401)
		expect((await webhook(post('private'))).status).toBe(401)
		expect(logged).toHaveBeenCalledTimes(1)
		const [{ message, error }] = logged.mock.calls[0] as [{ message: string; error: string }]
		expect(message).toBe('webhook refused: verify threw')
		expect(error).toMatch(/^Error\n\s+at /)
		expect(error).not.toContain('private')
	})
})

describe('types', () => {
	it('exports the new names', () => {
		expectTypeOf(stet.standardWebhooks).returns.toEqualTypeOf<stet.WebhookVerify>()
		expect(stet.standardWebhooks).toBe(standardWebhooks)
	})

	it('takes a secret or a verify, not both', () => {
		const tags = () => []
		const secret = () => 's'
		const verify = () => true
		// Never called: for the typecheck
		expectTypeOf(() => {
			// @ts-expect-error
			createWebhook({ verify, secret, tags })
			// @ts-expect-error
			createWebhook({ verify, header: 'h', tags })
			// @ts-expect-error
			createWebhook({ verify, encoding: 'hex', tags })
			// @ts-expect-error
			createWebhook({ secret, tags })
			// @ts-expect-error
			createWebhook({ tags })
		}).toBeFunction()
	})
})
