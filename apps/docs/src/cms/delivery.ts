import { ContentClient } from '@obelism/content'
import { createSourceFetch } from '@obelism/stet'
import { env } from 'cloudflare:workers'
import { fixtureReader } from './fixture.ts'
import { clientReader, type Reader } from './reader.ts'

const sourceFetch = createSourceFetch({
	name: 'content',
	fetch: (input, init) => fetch(input, init),
	readBudget: () => null,
})

export const contentEnvironment = () => {
	const value = env.CONTENT_ENVIRONMENT
	return value === 'develop' || value === 'staging' ? value : 'production'
}

/**
 * The client reads a 404 as "no such page". One that is not the delivery API's,
 * whose own are JSON, has to fail instead, or it is cached as that.
 */
const contentFetch: typeof fetch = async (input, init) => {
	const url = input instanceof Request ? input.url : String(input)
	const response = await sourceFetch(url, init)
	if (
		response.status === 404 &&
		!response.headers.get('Content-Type')?.includes('application/json')
	) {
		throw new Error('Not the Content delivery API')
	}
	return response
}

let warned = false
// Kept, as a client learns where the API answers its token
let known: { token: string; reader: Reader } | undefined

/**
 * Published content. Without a token in `waku dev`, as in a fresh clone, the
 * fixture. A deployed Worker never shows that.
 */
export function delivery(): Reader {
	const token = env.CONTENT_DELIVERY_TOKEN
	if (!token) {
		if (!import.meta.env.DEV) {
			throw new Error('CONTENT_DELIVERY_TOKEN is not set')
		}
		if (!warned) {
			warned = true
			console.warn('CONTENT_DELIVERY_TOKEN is not set: showing the fixture, not the real content')
		}
		return fixtureReader
	}
	if (known?.token !== token) {
		const client = new ContentClient({
			token,
			space: env.CONTENT_SPACE_ID,
			environment: contentEnvironment(),
			fetch: contentFetch,
		})
		known = { token, reader: clientReader(client) }
	}
	return known.reader
}
