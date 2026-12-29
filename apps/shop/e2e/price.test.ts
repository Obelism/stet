// One real change in the store, up and back, each followed by the webhook Shopify
// would send. Everything else about caching is tested against a fake source.
import { test } from 'node:test'
import { cardPrice, freshness, productPrice, warm, webhook, type Surface } from './helpers.ts'
import * as store from './store.ts'

const HANDLE = 'forest-road'
const PDP = `/products/${HANDLE}`
const LIST = '/collections/north'

const surfaces = (price: number): Record<string, Surface> => ({
	product: {
		path: PDP,
		// The buy form gets the product as data on a navigation
		html: (page) => productPrice(page.html) === price,
		rsc: (flight) => Number(flight.product?.variant.price.amount) === price,
	},
	list: {
		path: LIST,
		html: (page) => cardPrice(page.html, HANDLE) === price,
		rsc: (flight) => cardPrice(flight.html, HANDLE) === price,
	},
})

test('a price change, and its undo, show on a product and a list page', async () => {
	const product = await store.product(HANDLE)
	const variant = store.cheapest(product)
	const was = Number(variant.price)
	const price = store.nextPrice(variant.price)
	const set = (to: number) =>
		store.updateVariants(HANDLE, product.id, `price -> ${to}`, [
			{ id: variant.id, price: String(to) },
		])
	const follow = (name: string, to: number) =>
		freshness(
			name,
			() => webhook('products/update', product.id, HANDLE),
			async () => Number((await store.live(HANDLE))?.priceRange.minVariantPrice.amount) === to,
			surfaces(to),
		)
	await warm([PDP, LIST])
	let restored = false
	try {
		await set(price)
		await follow('price', price)
		await set(was)
		restored = true
		await follow('undo', was)
	} finally {
		if (!restored) {
			await set(was)
			await webhook('products/update', product.id, HANDLE)
		}
	}
})
