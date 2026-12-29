import { env } from 'cloudflare:workers'
import { createSourceFetch, defineData } from '@obelism/stet'

export type Product = { handle: string; title: string; price: number; updatedAt: number }
export type Collection = { id: string; title: string; products: Product[] }

const sourceFetch = createSourceFetch({
	name: 'shop',
	fetch: (input, init) => env.SOURCE.fetch(input, init),
	readBudget: (headers) => {
		const limit = headers.get('X-RateLimit-Limit')
		const remaining = headers.get('X-RateLimit-Remaining')
		const reset = headers.get('X-RateLimit-Reset')
		return limit && remaining && reset
			? { limit: Number(limit), remaining: Number(remaining), resetAt: Number(reset) * 1000 }
			: null
	},
})

async function query<T>(path: string): Promise<T> {
	const response = await sourceFetch(`https://source.internal${path}`)
	if (!response.ok) {
		throw new Error(`Source answered ${response.status}`)
	}
	const body = await response.json<{ data?: T; errors?: { message: string }[] }>()
	if (body.errors || !body.data) {
		throw new Error(`Source errors: ${body.errors?.map((error) => error.message).join(', ')}`)
	}
	return body.data
}

async function loadProduct(handle: string) {
	const path = '/products/' + encodeURIComponent(handle)
	return (await query<{ product: Product | null }>(path)).product
}

const versionsOf = (products: Product[]) =>
	Object.fromEntries(products.map(({ handle, updatedAt }) => [handle, updatedAt]))

export const getProduct = defineData({
	name: 'product',
	version: 2,
	maxAge: 300,
	tags: (_: Product | null, { handle }: { handle: string }) => [`product:${handle}`],
	versions: (product: Product | null) => versionsOf(product ? [product] : []),
	load: ({ handle }) => loadProduct(handle),
})

export const getCollection = defineData({
	name: 'collection',
	version: 2,
	maxAge: 300,
	versions: (collection: Collection) => versionsOf(collection.products),
	tags: (collection: Collection, { id }: { id: string }) => [
		`collection:${id}`,
		...collection.products.map((product) => `product:${product.handle}`),
	],
	load: async ({ id }) =>
		(await query<{ collection: Collection }>(`/collections/${encodeURIComponent(id)}`)).collection,
})

// A short life, so the page tests can change it without purging the page
export const getFlaky = defineData({
	name: 'flaky',
	maxAge: 1,
	tags: (_: Product | null, { handle }: { handle: string }) => [`flaky:${handle}`],
	load: ({ handle }) => loadProduct(handle),
})

// May change shape in any deployment, so none reads what another one cached
export const getPinned = defineData({
	name: 'pinned',
	crossVersion: false,
	maxAge: 300,
	tags: (_: Product | null, { handle }: { handle: string }) => [`product:${handle}`],
	load: ({ handle }) => loadProduct(handle),
})
