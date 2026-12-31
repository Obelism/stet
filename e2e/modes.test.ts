import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { calls, freshKey, get, healthy, rolledOut, rsc } from './helpers.ts'

const BROWSER_CACHE = 'public, max-age=0, must-revalidate'

before(async () => {
	await healthy()
	await rolledOut()
})

test('a: static pages and assets are served as assets', async () => {
	const home = await get('/')
	assert.equal(home.status, 200)
	assert.equal(home.cacheControl, BROWSER_CACHE)
	assert.match(home.body, /Static page/)

	const asset = /\/assets\/[^"']+\.js/.exec(home.body)![0]
	assert.equal((await get(asset)).cacheControl, 'public, max-age=31536000, immutable')

	const payload = await get('/RSC/R/_root.txt')
	assert.equal(payload.status, 200)
	assert.equal(payload.headers.get('x-robots-tag'), 'noindex')

	const slice = await get('/RSC/S/clock.txt')
	assert.equal(slice.status, 200)
	assert.equal(slice.cacheControl, 'private, no-store')
	assert.notEqual(slice.cache, 'HIT')
})

test('a: cached pages are a miss, then a hit, for HTML and RSC', async () => {
	const key = freshKey('a')
	for (const path of [`/products/${key}`, rsc(`/products/${key}`)]) {
		const first = await get(path)
		const second = await get(path)
		assert.equal(first.status, 200)
		assert.equal(first.cache, 'MISS', path)
		assert.equal(second.cache, 'HIT', path)
		assert.equal(second.renderedAt, first.renderedAt)
		assert.ok(first.renderedAt)
		assert.equal(second.cacheControl, BROWSER_CACHE)
		assert.equal(second.headers.get('cache-tag'), null)
		assert.equal(second.headers.get('cloudflare-cdn-cache-control'), null)
		assert.doesNotMatch(second.headers.get('vary') ?? '', /x-waku-etags/i)
	}
	assert.equal(await calls(`product:${key}`), 1)

	await get(`/collections/${key}`)
	assert.equal((await get(`/collections/${key}`)).cache, 'HIT')
	assert.equal(await calls(`collection:${key}`), 1)
})

test('a: a missing product is a 404 from the cache, on a navigation too', async () => {
	const key = freshKey('missing')
	const html = `/products/${key}`
	const paths = [html, rsc(html)]
	// Waku answers a client navigation with a 200, the status is in the payload
	const statusOf = (path: string) => (path === html ? 404 : 200)
	for (const path of paths) {
		const first = await get(path)
		const second = await get(path)
		assert.equal(first.status, statusOf(path))
		assert.equal(first.cache, 'MISS', path)
		assert.equal(second.cache, 'HIT', path)
		assert.equal(second.status, statusOf(path))
		if (path !== html) {
			assert.match(second.body, /\{\\"status\\":404\}/)
		}
	}
	assert.equal(await calls(`product:${key}`), 1)
})

test('a: a dynamic page is never cached or shared between cookies', async () => {
	for (const path of ['/account', rsc('/account')]) {
		for (const user of ['alice', 'bob', 'alice', undefined]) {
			const page = await get(path, user ? { cookie: `user=${user}` } : {})
			assert.equal(page.status, 200)
			assert.equal(page.cacheControl, 'private, no-store')
			assert.notEqual(page.cache, 'HIT')
			assert.ok(page.body.includes(`Signed in as: ${user ?? 'nobody'}`), `${path} ${user}`)
		}
	}
})

test('a: a dynamic page beside a cached param route is not cached', async () => {
	for (const path of ['/products/new', rsc('/products/new')]) {
		for (const user of ['alice', 'bob', undefined]) {
			const page = await get(path, user ? { cookie: `user=${user}` } : {})
			assert.equal(page.status, 200)
			assert.equal(page.cacheControl, 'private, no-store', path)
			assert.notEqual(page.cache, 'HIT')
			assert.ok(page.body.includes(`Draft by: ${user ?? 'nobody'}`), `${path} ${user}`)
		}
	}
})

test('a: a browser gets a 304 for a page it has, HTML and RSC', async () => {
	const key = freshKey('etag')
	for (const path of [`/products/${key}`, rsc(`/products/${key}`)]) {
		const encoding = { 'accept-encoding': 'br' }
		await get(path, encoding)
		const page = await get(path, encoding)
		const etag = page.headers.get('etag') ?? ''
		assert.match(etag, /^W\//, path)
		assert.equal(page.headers.get('content-encoding'), 'br', path)

		const again = await get(path, { ...encoding, 'if-none-match': etag })
		assert.equal(again.status, 304, path)
		assert.equal(again.body, '', path)
		assert.equal(again.headers.get('etag'), etag, path)
		assert.equal((await get(path, encoding)).cache, 'HIT', path)
	}
})

test('b: cookies, tracking params and etags neither fragment nor leak into the cache', async () => {
	const key = freshKey('b')
	const noise = {
		cookie: 'user=secretcookie',
		authorization: 'Bearer secretbearer',
		'x-waku-etags': JSON.stringify({ root: 1, 'layout:/': 1, [`route:/products/${key}`]: 1 }),
	}
	const cases = [
		[`/products/${key}?utm_source=secretutm`, `/products/${key}`],
		[rsc(`/products/${key}`, 'utm_source=secretutm'), rsc(`/products/${key}`)],
	]
	for (const [dirty, clean] of cases) {
		const first = await get(dirty!, noise)
		const plain = await get(clean!)
		const other = await get(dirty!.replace('secretutm', 'other'), { cookie: 'user=two' })
		assert.equal(first.cache, 'MISS', dirty)
		assert.equal(plain.cache, 'HIT', clean)
		assert.equal(other.cache, 'HIT', dirty)
		assert.equal(plain.renderedAt, first.renderedAt)
		assert.equal(other.renderedAt, first.renderedAt)
		assert.doesNotMatch(plain.body, /secretcookie|secretbearer|secretutm/)
		// Complete, not the leftover of one visitor's etags
		assert.match(plain.body, new RegExp(`Product ${key}`))
		assert.match(plain.body, /Home/)
	}
	assert.equal(await calls(`product:${key}`), 1)
})

test('b: an allowed search param gets its own entry', async () => {
	const key = freshKey('b')
	await get(`/collections/${key}?sort=price&utm=1`)
	assert.equal((await get(`/collections/${key}?utm=2&sort=price`)).cache, 'HIT')
	assert.equal((await get(`/collections/${key}?sort=name`)).cache, 'MISS')
	assert.equal(await calls(`collection:${key}`), 1)
})

test('g: a page with a render error is not cached', async () => {
	const key = freshKey('g')
	for (const path of [`/broken/${key}`, rsc(`/broken/${key}`)]) {
		for (let i = 0; i < 2; i++) {
			const page = await get(path)
			assert.equal(page.status, 200)
			assert.equal(page.cacheControl, 'private, no-store', path)
			assert.notEqual(page.cache, 'HIT')
		}
	}
})

test('a draft cookie renders without the cache', async () => {
	const path = `/products/${freshKey('draft')}`
	const cookie = `draft=${process.env.ADMIN_TOKEN}`
	for (const target of [path, rsc(path)]) {
		const cached = await get(target)
		assert.equal((await get(target)).cache, 'HIT')
		const first = await get(target, { cookie })
		const second = await get(target, { cookie })
		assert.equal(first.status, 200)
		assert.notEqual(second.cache, 'HIT', target)
		assert.notEqual(first.renderedAt, cached.renderedAt)
		assert.notEqual(second.renderedAt, first.renderedAt)
		// Neither a wrong token nor the draft itself changes what others get
		for (const headers of [{ cookie: 'draft=nope' }, { cookie: '' }]) {
			const other = await get(target, headers)
			assert.equal(other.cache, 'HIT', target)
			assert.equal(other.renderedAt, cached.renderedAt)
		}
	}
})
