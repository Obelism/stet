import { createHmac } from 'node:crypto'
import * as v from 'valibot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Issue, StandardSchemaV1 } from '../src/standard-schema.ts'
import { createWebhook } from '../src/webhook.ts'
import { env } from './cloudflare-workers.ts'

const enqueue = vi.fn(async () => {})
let logged: ReturnType<typeof vi.spyOn<Console, 'error'>>

beforeEach(() => {
	enqueue.mockClear()
	env.REVALIDATOR = { getByName: () => ({ enqueue }) }
	logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => logged.mockRestore())

const signed = (body: unknown) => {
	const text = JSON.stringify(body)
	return new Request('https://shop.test/webhook', {
		method: 'POST',
		body: text,
		headers: { 'X-Signature': createHmac('sha256', 'secret').update(text).digest('base64') },
	})
}

const options = { secret: () => 'secret', header: 'X-Signature' }

function schemaOf<Output>(
	validate: StandardSchemaV1<unknown, Output>['~standard']['validate'],
): StandardSchemaV1<unknown, Output> {
	return { '~standard': { version: 1, vendor: 'test', validate } }
}

const refusedWith = async (schema: StandardSchemaV1, body: unknown = {}) => {
	const tags = vi.fn(() => ['a'])
	const response = await createWebhook({ ...options, schema, tags })(signed(body))
	expect(response.status).toBe(400)
	expect(await response.text()).toBe('Invalid payload')
	expect(tags).not.toHaveBeenCalled()
	expect(enqueue).not.toHaveBeenCalled()
	expect(logged).toHaveBeenCalledTimes(1)
	const [{ message, error }] = logged.mock.calls[0] as unknown as [
		{ message: string; error: string },
	]
	expect(message).toBe('webhook payload refused')
	return error
}

const issuesAt = (...paths: Issue['path'][]) =>
	schemaOf(() => ({ issues: paths.map((path) => ({ message: 'private', path })) }))

describe('createWebhook with a schema', () => {
	it.each([
		['sync', schemaOf(() => ({ value: 'checked' }))],
		['async', schemaOf(async () => ({ value: 'checked' }))],
	])('gives `tags` the value of the schema, %s', async (_, schema) => {
		const hook = createWebhook({ ...options, schema, tags: (payload) => [payload] })
		expect((await hook(signed({}))).status).toBe(202)
		expect(enqueue).toHaveBeenCalledWith(['checked'])
	})

	it('does not run for an unsigned request', async () => {
		const validate = vi.fn(() => ({ value: 'a' }))
		const hook = createWebhook({ ...options, schema: schemaOf(validate), tags: () => ['a'] })
		const request = new Request('https://shop.test/webhook', { method: 'POST', body: '{}' })
		expect((await hook(request)).status).toBe(401)
		expect(validate).not.toHaveBeenCalled()
	})

	it('logs the paths of the issues, not the messages', async () => {
		const error = await refusedWith(
			issuesAt(['variants', 0, 'sku'], [{ key: 'handle' }], [], undefined),
		)
		expect(error).toBe('refused by the schema at variants.0.sku, handle, (root), (root)')
	})

	it('hides a key that is no field name', async () => {
		const error = await refusedWith(
			issuesAt(['by', 'ann@shop.test'], ['123456'], [Symbol('private')], ['a'.repeat(33)]),
		)
		expect(error).toBe('refused by the schema at by.*, *, *, *')
	})

	it('logs at most 5 paths, of limited length', async () => {
		const long = Array.from({ length: 100 }, () => 'field')
		const error = await refusedWith(issuesAt(...Array.from({ length: 9 }, () => long)))
		const paths = error.replace('refused by the schema at ', '').split(', ')
		expect(paths).toHaveLength(5)
		expect(paths[0]).toHaveLength(100)
	})

	it.each([
		[
			'throws',
			() => {
				throw new TypeError('private')
			},
		],
		['rejects', () => Promise.reject(new TypeError('private'))],
	])('answers 400 when the schema %s', async (_, validate) => {
		const error = await refusedWith(schemaOf(validate))
		expect(error).toMatch(/^TypeError\n\s+at /)
		expect(error).not.toContain('private')
	})
})

describe.each([
	[
		'zod',
		z.object({ handle: z.string().transform((handle) => handle.toUpperCase()) }),
		z.object({ handle: z.string().default('none') }),
		z.object({ handle: z.string().refine(async (handle) => handle === 'shirt') }),
		z.record(z.string(), z.number()),
	],
	[
		'valibot',
		v.object({
			handle: v.pipe(
				v.string(),
				v.transform((handle) => handle.toUpperCase()),
			),
		}),
		v.object({ handle: v.optional(v.string(), 'none') }),
		v.objectAsync({
			handle: v.pipeAsync(
				v.string(),
				v.checkAsync(async (handle) => handle === 'shirt'),
			),
		}),
		v.record(v.string(), v.number()),
	],
])('createWebhook with %s', (_, transforms, defaults, checks, record) => {
	const accepted = async (schema: StandardSchemaV1<unknown, { handle: string }>, body: unknown) => {
		const tags = vi.fn((payload: { handle: string }) => [payload.handle])
		expect((await createWebhook({ ...options, schema, tags })(signed(body))).status).toBe(202)
		return tags.mock.calls[0]![0]
	}

	it('gives `tags` the transformed payload, without unknown keys', async () => {
		expect(await accepted(transforms, { handle: 'shirt', other: 1 })).toEqual({ handle: 'SHIRT' })
		expect(enqueue).toHaveBeenCalledWith(['SHIRT'])
	})

	it('fills in a default', async () => {
		expect(await accepted(defaults, {})).toEqual({ handle: 'none' })
	})

	it('waits for an async check', async () => {
		expect(await accepted(checks, { handle: 'shirt' })).toEqual({ handle: 'shirt' })
		enqueue.mockClear()
		await refusedWith(checks, { handle: 'private' })
	})

	it('logs where the payload is wrong, and nothing else of it', async () => {
		expect(await refusedWith(transforms, { handle: 5550100, other: 'private' })).toBe(
			'refused by the schema at handle',
		)
	})

	it('hides a key of a record that is no field name', async () => {
		expect(await refusedWith(record, { 'ann@shop.test': 'private' })).toBe(
			'refused by the schema at *',
		)
	})
})
