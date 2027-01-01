import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { APP, get, healthy, rolledOut, rsc } from './helpers.ts'

before(async () => {
	await healthy()
	await rolledOut()
})

const cart = (body: string) => /In your cart: (\d+)/.exec(body)?.[1]

test('a cached page is the same for two visitors, and their lazy slice their own', async () => {
	for (const count of ['2', '7']) {
		const headers = { cookie: `demo_cart=${count}` }
		for (const path of ['/cart', rsc('/cart')]) {
			await get(path, headers)
			const page = await get(path, headers)
			assert.equal(page.cache, 'HIT', path)
			assert.equal(cart(page.body), undefined, path)
		}
		const slice = await get('/RSC/S/cart.txt', headers)
		assert.equal(cart(slice.body), count)
		assert.equal(slice.cacheControl, 'private, no-store')
		assert.notEqual(slice.cache, 'HIT')

		const added = await fetch(`${APP}/api/cart`, { method: 'POST', headers })
		assert.equal(added.status, 204)
		assert.match(added.headers.get('set-cookie')!, new RegExp(`^demo_cart=${Number(count) + 1};`))
	}
})
