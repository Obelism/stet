import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
	calls,
	evictData,
	freshKey,
	get,
	healthy,
	rolledOut,
	rsc,
	sleep,
	source,
	until,
} from './helpers.ts'

// /flaky/[id] is fresh for 5 seconds and stale-while-revalidate for 20
const PAST_MAX_AGE_MS = 7000
const PAST_SWR_MS = 28_000

before(async () => {
	await healthy()
	await rolledOut()
})
after(healthy)

test('a failing refresh keeps the good page, during and after stale-while-revalidate', async () => {
	const key = freshKey('flaky')
	const paths = [`/flaky/${key}`, rsc(`/flaky/${key}`)]
	const read = async (path: string) => {
		const page = await get(path)
		assert.equal(page.status, 200, path)
		assert.match(page.body, /Price: /, `${path} is broken`)
		return page
	}
	for (const path of paths) {
		await read(path)
		assert.equal((await read(path)).cache, 'HIT')
	}
	const loaded = await calls(`product:${key}`)
	await source('price', { handle: key, price: -1 })

	await sleep(PAST_MAX_AGE_MS)
	for (const path of paths) {
		assert.equal((await read(path)).cache, 'UPDATING', path)
	}
	await sleep(3000)
	assert.ok((await calls(`product:${key}`)) > loaded, 'no refresh was attempted')
	for (const path of paths) {
		await read(path)
	}

	await sleep(PAST_SWR_MS)
	for (const path of paths) {
		assert.equal((await read(path)).cache, 'STALE', path)
	}

	await source('price', { handle: key, price: 20 })
	for (const path of paths) {
		await until(
			'the new price',
			40,
			() => read(path),
			(page) => /Price: (<!-- -->)?20|Price: 20/.test(page.body),
		)
	}
})

test('an unchanged page is revalidated with a 304', async () => {
	const key = freshKey('same')
	const paths = [`/flaky/${key}`, rsc(`/flaky/${key}`)]
	for (const path of paths) {
		await get(path)
	}
	await sleep(PAST_SWR_MS)
	for (const path of paths) {
		const page = await get(path)
		assert.equal(page.status, 200)
		assert.equal(page.cache, 'REVALIDATED', path)
		assert.match(page.body, /Price: 10/)
		assert.equal((await get(path)).cache, 'HIT')
	}
})

test('a browser that still has a payload the cache lost gets a 304, and fills the cache', async () => {
	const key = freshKey('lost')
	const path = rsc(`/flaky/${key}`)
	const etag = (await get(path)).headers.get('etag')
	assert.ok(etag)
	await evictData([`flaky:${key}`])
	await sleep(3000)
	const payload = await get(path, { 'if-none-match': etag })
	assert.equal(payload.cache, 'MISS')
	assert.equal(payload.status, 304)
	assert.equal((await get(path)).cache, 'HIT')
})
