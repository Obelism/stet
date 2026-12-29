import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { freshKey, get, healthy, rolledOut, rsc } from './helpers.ts'

before(async () => {
	await healthy()
	await rolledOut()
})

const visitorOf = (headers: Headers) =>
	/visitor=([\w-]+)/.exec(headers.get('set-cookie') ?? '')?.[1]

test('a cookie from the gateway is on each response of a cached page, and not in the cache', async () => {
	const path = `/products/${freshKey('hook')}`
	const first = await get(path, { 'x-new-visitor': '1' })
	const second = await get(path, { 'x-new-visitor': '1' })
	const third = await get(path)
	const visitors = [visitorOf(first.headers), visitorOf(second.headers)]
	console.log('gateway:', first.cache, second.cache, third.cache, second.cacheControl)

	assert.ok(visitors[0] && visitors[1], 'no cookie')
	assert.notEqual(visitors[0], visitors[1])
	assert.equal(second.cache, 'HIT')
	assert.match(first.cacheControl!, /^private/)
	assert.match(second.cacheControl!, /^private/)
	assert.equal(third.cache, 'HIT')
	assert.equal(third.headers.get('set-cookie'), null)
	assert.equal(third.cacheControl, 'public, max-age=0, must-revalidate')
	for (const page of [first, second, third]) {
		for (const visitor of visitors) {
			assert.ok(!page.body.includes(visitor!), 'a cookie value reached a page')
		}
	}
})

test('static pages and payloads get the cookie too', async () => {
	for (const path of ['/', rsc('/_root')]) {
		const page = await get(path, { 'x-new-visitor': '1' })
		assert.equal(page.status, 200, path)
		assert.ok(visitorOf(page.headers), `no cookie on ${path}`)
		assert.match(page.cacheControl!, /^private/, path)
		const plain = await get(path)
		assert.equal(plain.headers.get('set-cookie'), null, path)
		assert.match(plain.cacheControl!, /^public/, path)
	}
})
