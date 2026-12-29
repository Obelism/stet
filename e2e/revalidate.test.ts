import assert from 'node:assert/strict'
import { afterEach, before, test } from 'node:test'
import {
	calls,
	freshKey,
	get,
	healthy,
	evictData,
	purgeData,
	revalidate,
	revalidator,
	rolledOut,
	rsc,
	sleep,
	source,
	until,
	webhook,
} from './helpers.ts'

// Past the purge of a webhook
const PURGED_MS = 13_000

before(async () => {
	await healthy()
	await rolledOut()
})
afterEach(healthy)

test('d: a signed webhook updates product and collection, and never reverts', async () => {
	const key = freshKey('d')
	const product = `/products/${key}`
	const collection = `/collections/${key}`
	assert.equal((await get(product)).price(), 10)
	assert.equal((await get(collection)).price(key), 10)

	await source('price', { handle: key, price: 42 })
	assert.equal(await webhook({ handle: key }, 'wrong-secret'), 401)
	await sleep(3000)
	assert.equal((await get(product)).price(), 10)
	assert.equal(await calls(`product:${key}`), 1)

	assert.equal(await webhook({ handle: key }), 202)
	const sent = Date.now()
	const seen: (number | undefined)[][] = []
	// Past the 15 seconds that what is read while settling lives. One request at a time, as parallel
	// misses could each refresh the data
	for (let i = 0; i < 25; i++) {
		const p = await get(product)
		const c = await get(collection)
		const navigation = await get(rsc(product))
		const payload = /"Price: ",(\d+)/.exec(navigation.body)?.[1]
		seen.push([p.price(), c.price(key), Number(payload)])
		await sleep(1000)
	}
	console.log('d: prices [product, collection, navigation] per second', JSON.stringify(seen))
	for (const column of [0, 1, 2]) {
		const values = seen.map((row) => row[column])
		const first = values.indexOf(42)
		assert.ok(first !== -1, `column ${column} never updated`)
		assert.deepEqual(new Set(values.slice(first)), new Set([42]), `column ${column} reverted`)
	}
	// One load, one after the purge, one after the second purge that the changed answer causes, then
	// at most one per 15 seconds while settling, which the example does for 40
	const elapsed = Date.now() - sent
	const most = 3 + Math.floor(Math.min(40_000, elapsed) / 15_000)
	for (const item of [`product:${key}`, `collection:${key}`]) {
		const count = await calls(item)
		console.log(`d: ${item.split(':')[0]} ${count} calls in ${elapsed} ms, at most ${most}`)
		assert.ok(count >= 2 && count <= most, `${item}: ${count} calls, at most ${most}`)
	}
})

test('e: with the source down, a purged page keeps the old value briefly, then recovers', async () => {
	const key = freshKey('e')
	const path = `/products/${key}`
	const warm = await get(path)
	assert.equal(warm.price(), 10)

	await source('config', { fail: '500' })
	await source('price', { handle: key, price: 55 })
	assert.equal(await webhook({ handle: key }), 202)
	await sleep(PURGED_MS)

	const stale = await get(path)
	assert.equal(stale.status, 200)
	assert.equal(stale.price(), 10)
	assert.notEqual(stale.renderedAt, warm.renderedAt)
	assert.ok((await calls(`product:${key}`)) > 1, 'no refresh was attempted')
	const again = await get(path)
	assert.equal(again.cache, 'HIT')
	assert.equal(again.renderedAt, stale.renderedAt)

	await source('config', { fail: null })
	const recovered = await until(
		'the new price',
		40,
		() => get(path),
		(page) => page.price() === 55,
	)
	assert.equal(recovered.status, 200)
})

test('e: cold data falls back to the KV copy', async () => {
	const key = freshKey('e-cold')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	// KV is eventually consistent
	await sleep(5000)

	await source('config', { fail: '500' })
	await source('price', { handle: key, price: 77 })
	await evictData([`product:${key}`])
	await sleep(3000)

	const fallback = await get(path)
	assert.equal(fallback.status, 200)
	assert.equal(fallback.price(), 10)
	assert.equal(await calls(`product:${key}`), 2)

	const unknown = await get(`/products/${freshKey('e-unknown')}`)
	assert.equal(unknown.status, 500)
	assert.equal(unknown.cacheControl, 'private, no-store')

	// What was removed is not served from the copy
	await purgeData([`product:${key}`])
	await sleep(3000)
	assert.equal((await get(path)).status, 500)

	await source('config', { fail: null })
	await until(
		'the new price',
		60,
		() => get(path),
		(page) => page.price() === 77,
	)
})

test('too many tags at once invalidate everything, keeping what is stale', async () => {
	const key = freshKey('all')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	await source('price', { handle: key, price: 44 })
	await source('config', { fail: '500' })

	await until('an idle revalidator', 120, revalidator, (stats) => stats.pending === 0)
	const { calls: before } = await revalidator()
	// None of them is a tag of this page
	await revalidate(Array.from({ length: 501 }, (_, i) => `${key}-unrelated-${i}`))
	await until('the purge', 90, revalidator, (stats) => stats.pending === 0)
	assert.equal((await revalidator()).calls - before, 2)
	const stale = await get(path)
	assert.equal(stale.status, 200)
	assert.equal(stale.price(), 10)
	assert.ok((await calls(`product:${key}`)) > 1, 'the data was not invalidated')

	await source('config', { fail: null })
	await until(
		'the new price',
		60,
		() => get(path),
		(page) => page.price() === 44,
	)
})
