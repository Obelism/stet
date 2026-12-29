import { createHmac, randomBytes } from 'node:crypto'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from '../src/pages/_api/api/content/webhook.ts'

const stet = vi.hoisted(() => ({ revalidateTags: vi.fn(), hardPurge: vi.fn() }))
vi.mock('@obelism/stet', () => stet)

const key = randomBytes(24)

const deliver = (
	type: string,
	signWith = key,
	entry = { contentType: 'docsPage', path: 'docs/a' } as Record<string, string | null>,
	data: Record<string, unknown> = {},
) => {
	const body = JSON.stringify({ type, data: { entry, ...data } })
	const id = 'msg_1'
	const timestamp = String(Math.floor(Date.now() / 1000))
	const signature = createHmac('sha256', signWith)
		.update(`${id}.${timestamp}.${body}`)
		.digest('base64')
	return POST(
		new Request('https://example.com/api/content/webhook', {
			method: 'POST',
			body,
			headers: {
				'webhook-id': id,
				'webhook-timestamp': timestamp,
				'webhook-signature': `v1,${signature}`,
			},
		}),
	)
}

beforeEach(() => {
	vi.clearAllMocks()
	env.CONTENT_WEBHOOK_SECRET = `whsec_${key.toString('base64')}`
})

it('refreshes what Content says was published', async () => {
	expect((await deliver('entry.published')).status).toBe(204)
	expect(stet.revalidateTags).toHaveBeenCalledWith(['docs', 'doc:a'])
	expect(stet.hardPurge).not.toHaveBeenCalled()
})

it('purges what was taken off the site', async () => {
	await deliver('entry.unpublished')
	expect(stet.hardPurge).toHaveBeenCalledWith(['doc:a'])
})

it('refuses a wrong signature', async () => {
	expect((await deliver('entry.published', randomBytes(24))).status).toBe(401)
	expect(stet.revalidateTags).not.toHaveBeenCalled()
})

it('refuses everything without a secret', async () => {
	delete env.CONTENT_WEBHOOK_SECRET
	expect((await deliver('entry.published')).status).toBe(401)
	expect(stet.revalidateTags).not.toHaveBeenCalled()
})

it.each([
	['entry.published', 'page', 'home', {}, ['home']],
	['entry.published', null, 'docs', {}, ['content']],
	['model.changed', null, null, {}, ['content']],
	[
		'entry.moved',
		'docsPage',
		'docs/b',
		{ previousPath: 'docs/a' },
		['docs', 'doc:b', 'doc:a', 'redirects'],
	],
] as const)('names what %s of %s at %s changed', async (type, contentType, path, data, tags) => {
	await deliver(type, key, { contentType, path }, data)
	expect(stet.revalidateTags).toHaveBeenCalledWith(tags)
})

it('refreshes nothing for a test delivery', async () => {
	await deliver('webhook.test')
	expect(stet.revalidateTags).not.toHaveBeenCalled()
})

it.each(['entry.unpublished', 'entry.deleted'])('purges the home page that is %s', async (type) => {
	await deliver(type, key, { contentType: 'page', path: 'home' })
	expect(stet.hardPurge).toHaveBeenCalledWith(['home'])
})

it('refuses a body over 1 MiB without reading all of it', async () => {
	let pulled = 0
	const body = new ReadableStream({
		pull(controller) {
			pulled++
			controller.enqueue(new Uint8Array(512 * 1024))
			if (pulled === 100) {
				controller.close()
			}
		},
	})
	const request = new Request('https://example.com/api/content/webhook', {
		method: 'POST',
		body,
		duplex: 'half',
	} as RequestInit)
	expect((await POST(request)).status).toBe(413)
	expect(pulled).toBeLessThan(6)
})
