// What a caller reads from the answer, with a real `fetch` against a real server.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSourceFetch } from '../src/rate-limiter.ts'
import { env } from './cloudflare-workers.ts'

let server: Server
let origin: string
let asked = 0
beforeAll(async () => {
	server = createServer((request, response) => {
		asked++
		if (request.url === '/old') {
			response.writeHead(308, { Location: '/new' }).end()
		} else {
			response.writeHead(201, { 'X-Source': 'yes' }).end('hello')
		}
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	env.RATE_LIMITER = {
		getByName: () => ({ acquire: async () => ({ allowed: true }), report: async () => {} }),
	}
})
afterAll(() => {
	server.close()
})

const sourceFetch = createSourceFetch({
	name: 'x',
	fetch: (input, init) => fetch(input, init),
	readBudget: () => null,
	timeout: 100,
})
const later = () => new Promise((resolve) => setTimeout(resolve, 200))

describe('an answer of createSourceFetch', () => {
	it('says where it came from, as the one of fetch does', async () => {
		asked = 0
		const response = await sourceFetch(`${origin}/old`)
		expect(response).toMatchObject({
			url: `${origin}/new`,
			redirected: true,
			type: 'basic',
			status: 201,
			ok: true,
		})
		expect(response.headers.get('X-Source')).toBe('yes')
		expect(asked).toBe(2)
		const copy = response.clone()
		expect(copy).toMatchObject({ url: `${origin}/new`, redirected: true })
		expect(await copy.text()).toBe('hello')
		expect(await response.text()).toBe('hello')
	})

	it('keeps its body after the timeout, and after the signal of the caller', async () => {
		const caller = new AbortController()
		const response = await sourceFetch(`${origin}/new`, { signal: caller.signal })
		await later()
		caller.abort()
		expect(await response.text()).toBe('hello')
	})

	it('has a body that streams and can be cancelled', async () => {
		const read = (await sourceFetch(`${origin}/new`)).body!.getReader()
		expect(new TextDecoder().decode((await read.read()).value)).toBe('hello')
		await read.cancel()
		await (await sourceFetch(`${origin}/new`)).body!.cancel()
	})
})
