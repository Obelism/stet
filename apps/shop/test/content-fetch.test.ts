import { ContentClient } from '@obelism/content'
import { describe, expect, it } from 'vitest'
import { deliveryOnly } from '../src/lib/cms/delivery-fetch.ts'

const home = (status: number, type: string, body: object) =>
	new ContentClient({
		token: 'token',
		fetch: deliveryOnly(async () =>
			Response.json(body, { status, headers: { 'Content-Type': type } }),
		),
	}).getPage('home')

describe('reading a page', () => {
	it('is null when the delivery API has none', async () => {
		await expect(home(404, 'application/json', { error: 'Not found' })).resolves.toBeNull()
	})

	it('fails on a 404 from anything else, so that it is not cached as no page', async () => {
		const problem = { title: 'No API endpoint exists at this path.', status: 404 }
		await expect(home(404, 'application/problem+json', problem)).rejects.toThrow('404')
	})
})
