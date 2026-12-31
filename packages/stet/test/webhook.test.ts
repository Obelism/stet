import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWebhook } from '../src/webhook.ts'
import { env } from './cloudflare-workers.ts'

const MB = 1024 * 1024

const enqueue = vi.fn(async () => {})
const webhook = createWebhook({ secret: () => 'secret', header: 'X-Signature', tags: () => ['a'] })

const signed = (body: string, headers: Record<string, string> = {}) =>
	new Request('https://shop.test/webhook', {
		method: 'POST',
		body,
		headers: {
			'X-Signature': createHmac('sha256', 'secret').update(body).digest('base64'),
			...headers,
		},
	})

const payload = (size: number) => JSON.stringify('x'.repeat(size - 2))

describe('createWebhook body limit', () => {
	beforeEach(() => {
		enqueue.mockClear()
		env.REVALIDATOR = { getByName: () => ({ enqueue }) }
	})

	it('accepts a body of exactly 1 MB', async () => {
		expect((await webhook(signed(payload(MB)))).status).toBe(202)
		expect(enqueue).toHaveBeenCalledWith(['a'])
	})
	it('rejects a body over 1 MB', async () => {
		expect((await webhook(signed(payload(MB + 1)))).status).toBe(413)
		expect(enqueue).not.toHaveBeenCalled()
	})
	it('rejects on the announced size, without reading', async () => {
		const request = signed('{}', { 'Content-Length': String(MB + 1) })
		expect((await webhook(request)).status).toBe(413)
		expect(request.bodyUsed).toBe(false)
	})
	it('stops reading a body that announced a smaller size', async () => {
		let pulled = 0
		const endless = new ReadableStream({
			pull: (controller) => {
				pulled++
				controller.enqueue(new Uint8Array(MB / 4))
			},
		})
		const request = new Request('https://shop.test/webhook', {
			method: 'POST',
			body: endless,
			headers: { 'Content-Length': '2' },
			duplex: 'half',
		} as RequestInit)
		expect((await webhook(request)).status).toBe(413)
		expect(pulled).toBeLessThan(10)
	})
})

describe('createWebhook tags', () => {
	it('can read the headers, such as the topic', async () => {
		env.REVALIDATOR = { getByName: () => ({ enqueue }) }
		const byTopic = createWebhook({
			secret: () => 'secret',
			header: 'X-Signature',
			tags: (_, headers) => [headers.get('X-Topic')!],
		})
		await byTopic(signed('{}', { 'X-Topic': 'items/update' }))
		expect(enqueue).toHaveBeenCalledWith(['items/update'])
	})

	it('takes the signature from the given header only', async () => {
		const other = createWebhook({ secret: () => 'secret', header: 'X-Other', tags: () => ['a'] })
		expect((await other(signed('{}'))).status).toBe(401)
	})
})

describe('createWebhook without a secret', () => {
	it.each(['', undefined])('refuses a signed request and says why: %o', async (secret) => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const hook = createWebhook({
			secret: () => secret as string,
			header: 'X-Signature',
			tags: () => ['a'],
		})
		const response = await hook(signed('{}'))
		expect(response.status).toBe(401)
		expect(await response.text()).toBe('Invalid signature')
		expect(logged).toHaveBeenCalledWith({
			message: 'webhook refused: its secret is not set or empty',
		})
		await hook(signed('{}'))
		expect(logged).toHaveBeenCalledTimes(1)
		expect(enqueue).not.toHaveBeenCalled()
		logged.mockRestore()
	})
})

describe('createWebhook refusals', () => {
	const refused = async (body: string, tags: () => string[]) => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const hook = createWebhook({ secret: () => 'secret', header: 'X-Signature', tags })
		const { status } = await hook(signed(body))
		const calls = logged.mock.calls
		logged.mockRestore()
		return { status, calls }
	}
	const logs = (error: string) => ({
		status: 400,
		calls: [[{ message: 'webhook payload refused', error }]],
	})

	it('logs where `tags` throws, without a message that quotes the payload', async () => {
		const { status, calls } = await refused('{}', () => JSON.parse('private') as string[])
		expect(status).toBe(400)
		const [{ error }] = calls[0] as [{ error: string }]
		expect(error).toMatch(/^SyntaxError\n\s+at /)
		expect(error).toContain('webhook.test.ts')
		expect(error).not.toContain('private')
	})

	it('logs only the type of what is thrown and is no error', async () => {
		const tags = () => {
			throw 'private'
		}
		expect(await refused('{}', tags)).toEqual(logs('a thrown string'))
	})

	it('logs that a payload is not JSON, without quoting it', async () => {
		expect(await refused('private', () => ['a'])).toEqual(logs('not JSON'))
	})

	it('logs that a tag can not be used', async () => {
		expect(await refused('{}', () => [''])).toEqual(
			logs('a tag is empty, too long or not a string'),
		)
	})
})
