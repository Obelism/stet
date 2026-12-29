// Headers, metadata and cache keys, without a browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { shopConfig } from '../src/lib/config/index.ts'
import { APP, get, idle, revalidateContent, stats, until } from './helpers.ts'

const PRODUCT = '/products/blue-hour-summit'
const FRAMING = "frame-ancestors 'self'"

const cached = (path: string) =>
	until(`${path} to be cached`, 30, async () => (await get(path)).cache === 'HIT')

// A change in the last two minutes leaves a page living a second, so wait for one
// that stays
const cachedToStay = (path: string) =>
	until(`${path} to stay cached`, 200, async () => {
		if ((await get(path)).cache !== 'HIT') {
			return false
		}
		await sleep(3000)
		return (await get(path)).cache === 'HIT'
	})

test('every response may only be framed by the shop itself', async () => {
	await cachedToStay(PRODUCT)
	const asset = /\/assets\/[\w.-]+\.css/.exec((await get(PRODUCT)).body)![0]
	for (const path of [
		'/',
		PRODUCT,
		'/cart',
		'/nope',
		'/RSC/R/cart.txt?query=',
		'/api/cart',
		'/robots.txt',
		'/favicon.ico',
		asset,
	]) {
		const response = await fetch(`${APP}${path}`)
		await response.body?.cancel()
		assert.equal(response.headers.get('content-security-policy'), FRAMING, path)
	}
	assert.equal((await get(PRODUCT)).cache, 'HIT', 'added after the cache')
})

test('this copy of the store is not indexed', async () => {
	assert.equal((await get('/robots.txt')).body, 'User-agent: *\nDisallow: /\n')
})

test('canonical, Open Graph and JSON-LD URLs are absolute', async () => {
	// The site's own address, also when another host serves the page
	const SITE = shopConfig.site.url
	const { body } = await get(PRODUCT)
	const meta = (name: string) => new RegExp(`property="${name}" content="([^"]*)"`).exec(body)?.[1]
	assert.equal(/rel="canonical" href="([^"]*)"/.exec(body)?.[1], `${SITE}${PRODUCT}`)
	assert.equal(meta('og:url'), `${SITE}${PRODUCT}`)
	assert.match(meta('og:image')!, /^https:/)
	assert.match((await get('/cart')).body, new RegExp(`property="og:image" content="${SITE}/`))
	const schemas = [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)]
	assert.ok(schemas.length)
	for (const [, json] of schemas) {
		for (const [, url] of json!.matchAll(/"(?:url|item|logo)":"([^"]*)"/g)) {
			assert.match(url!, /^https:/)
		}
	}
})

test('only the options of the catalog are kept in the cache', async () => {
	await cached(`${PRODUCT}?Size=Large%2C+90+cm`)
	for (const query of ['Size=x1', 'Size=large%2C+90+cm', 'Frame=x2&Paper=Baryta']) {
		for (let i = 0; i < 2; i++) {
			const page = await get(`${PRODUCT}?${query}`)
			assert.equal(page.status, 200, query)
			assert.notEqual(page.cache, 'HIT', query)
			assert.equal(page.cacheControl, 'private, no-store', query)
		}
	}
})

// The custom domain shares its zone with Content's API, which `workers.dev` does
// not: only a load that starts from there shows whether it reaches the API.
// Last, as it leaves pages settling.
const DOMAIN = process.env.SHOP_DOMAIN ?? 'https://waku-photo-studio.obelism.studio'
const PAGES = ['/', '/collections/north']

test('content is read from the custom domain', async () => {
	await idle()
	const before = await stats()
	await revalidateContent(DOMAIN)
	await idle()
	await sleep(5000)

	// Nothing else visits meanwhile, so these start the loads
	for (const path of PAGES) {
		const response = await fetch(`${DOMAIN}${path}`)
		const html = (await response.text()).replace(/<script\b[\s\S]*?<\/script>/g, '')
		assert.equal(response.status, 200, path)
		assert.match(html, /<div class="_published_/, `${path}: no content`)
	}
	await sleep(5000)

	const { calls } = await stats()
	const since = (key: string) => (calls[key] ?? 0) - (before.calls[key] ?? 0)
	const made = { content: since('content'), failed: since('failed:content') }
	console.log('content calls from the custom domain', JSON.stringify(made))
	assert.ok(made.content >= PAGES.length, 'content was not read again')
	assert.equal(made.failed, 0, 'content calls failed')
})
