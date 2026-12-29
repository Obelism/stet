// Whether a Shopify webhook reaches what was cached. The payloads are cut down to
// the fields read, in the shape Shopify sends them.
import { describe, expect, it } from 'vitest'

import '../src/lib/collections/server.ts'
import '../src/lib/product/server.ts'
import { shopifyTags } from '../src/lib/webhook.ts'
import { registry } from '../../../packages/stet/src/define-data.ts'

const purged = (topic: string, payload: object) =>
	shopifyTags(payload, new Headers({ 'X-Shopify-Topic': topic }))

const product = {
	id: 'gid://shopify/Product/1',
	collection: { id: 'gid://shopify/Collection/9', handle: 'north' },
}
const thumbnail = {
	id: 'gid://shopify/Collection/9',
	handle: 'north',
	thumbnailProductId: product.id,
}

/** The tags of a cached read, by the name of its definition. */
const tagsOf = (name: string, result: unknown, args: object = {}) =>
	registry.get(name)!.tags(result as never, args as never)

const reads = {
	page: tagsOf('product', product, { handle: 'forest-road' }),
	/** Cached while the product was not published. */
	missing: tagsOf('product', undefined, { handle: 'forest-road' }),
	recommendations: tagsOf('product-recommendations', [], { handle: 'forest-road' }),
	home: tagsOf('catalog-products', [product]),
	collection: tagsOf('collection', product.collection, { handle: 'north' }),
	/** A list the product is not in, or not yet. */
	results: tagsOf('collection-results', { products: [] }, { handle: 'north' }),
	listing: tagsOf('collections-listing', [thumbnail]),
}

const reached = (tags: string[]) =>
	Object.entries(reads)
		.filter(([, read]) => read.some((tag) => tags.includes(tag)))
		.map(([name]) => name)

const PRODUCT = { id: 1, admin_graphql_api_id: product.id, handle: 'forest-road' }
const COLLECTION = { id: 9, admin_graphql_api_id: product.collection.id, handle: 'north' }

describe('a product webhook', () => {
	it('names the product and the lists', () => {
		expect(purged('products/update', PRODUCT)).toEqual([
			'products-index',
			'product-forest-road',
			'recommendations-forest-road',
			'product-1',
		])
	})

	it.each(['products/create', 'products/update'])(
		'%s reaches its pages, also one cached without it, and every list',
		(topic) => {
			expect(reached(purged(topic, PRODUCT))).toEqual([
				'page',
				'missing',
				'recommendations',
				'home',
				'results',
				'listing',
			])
		},
	)

	// Unpublishing from the channel arrives as a delete, or as an update
	it('reaches what showed a product that only its id names', () => {
		expect(purged('products/delete', { id: 1 })).toEqual(['products-index', 'product-1'])
		expect(reached(purged('products/delete', { id: 1 }))).toEqual([
			'page',
			'home',
			'results',
			'listing',
		])
	})
})

describe('a collection webhook', () => {
	// Membership changes come with `collections/update`, or with `products/update` above
	it('reaches the collection, its list, the listing and its products', () => {
		expect(reached(purged('collections/update', COLLECTION))).toEqual([
			'page',
			'collection',
			'results',
			'listing',
		])
	})

	it('reaches what showed a collection that only its id names', () => {
		expect(purged('collections/delete', { id: 9 })).toEqual(['collections-index', 'collection-9'])
		expect(reached(purged('collections/delete', { id: 9 }))).toEqual([
			'page',
			'collection',
			'listing',
		])
	})
})

it('purges nothing for another topic', () => {
	expect(purged('orders/create', { id: 1 })).toEqual([])
})
