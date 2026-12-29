// A source that answers old and new in turn for a while after a change.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { freshKey, get, healthy, rolledOut, rsc, sleep, source, until, webhook } from './helpers.ts'

// Long enough for several reads 15s apart: old, new, old, new
const ALTERNATES_S = 35
// Past the settle window of 40s and the 15s data read within it lives
const WATCH_MS = 60_000

before(async () => {
	await healthy()
	await rolledOut()
})
after(healthy)

/** Each price a page shows, in its HTML and in its client navigation payload. */
async function shown(path: string, items: string[]) {
	const page = await get(path)
	const navigation = await get(rsc(path))
	const product = !items.length
	const from = ({ headers }: typeof page) =>
		['cf-cache-status', 'age', 'cf-ray', 'x-data-reads']
			.map((name) => `${name}=${headers.get(name)}`)
			.join(' ')
	return {
		from: { html: from(page), rsc: from(navigation) },
		html: product ? [page.status === 404 ? 'none' : page.price()] : items.map((i) => page.price(i)),
		rsc: product
			? [/"Price: ",(\d+)/.exec(navigation.body)?.[1] ?? 'none']
			: items.map(
					(item) =>
						new RegExp(`"data-testid":"price-${item}","children":"Price: (\\d+)"`).exec(
							navigation.body,
						)?.[1],
				),
	}
}

/**
 * Reads once a second past the window. Once a new value was shown, in HTML or in
 * a payload, neither may show anything else again.
 */
async function neverBack(path: string, expected: (number | 'none')[], items: string[] = []) {
	const seen: string[] = []
	const arrived = new Set<number>()
	const back: string[] = []
	const start = Date.now()
	while (Date.now() - start < WATCH_MS) {
		const surfaces = await shown(path, items)
		for (const surface of ['html', 'rsc'] as const) {
			const values = surfaces[surface]
			expected.forEach((value, i) => {
				if (String(values[i]) === String(value)) {
					arrived.add(i)
				} else if (arrived.has(i)) {
					back.push(
						`${surface} ${items[i] ?? ''} ${values[i]} at ${(Date.now() - start) / 1000}s: ${surfaces.from[surface]}`,
					)
				}
			})
		}
		seen.push(`${surfaces.html.join(',')}/${surfaces.rsc.join(',')}`)
		await sleep(1000)
	}
	console.log('seen per second', JSON.stringify(seen))
	assert.equal(arrived.size, expected.length, 'every new value was shown')
	assert.deepEqual(back, [], 'old again after new')
}

test('a price is never old again once shown', async () => {
	const key = freshKey('alternate')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	await get(rsc(path))

	await source('price', { handle: key, price: 42, alternate: ALTERNATES_S })
	assert.equal(await webhook({ handle: key }), 202)
	await neverBack(path, [42])
})

// A 304 only updates `Cache-Control`, so what else was stored while settling has
// to be replaced by a 200 once the window is over
test('what was cached while settling is cached as before once the window is over', async () => {
	const key = freshKey('over')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	assert.equal(await webhook({ handle: key }), 202)
	await source('price', { handle: key, price: 42 })
	await until(
		'the new price',
		30,
		async () => (await get(path)).price(),
		(price) => price === 42,
	)

	// Past the window of 40s
	await sleep(60_000)
	await get(path)
	await sleep(5000)
	await get(path)
	await sleep(5000)
	const page = await get(path)
	assert.equal(page.headers.get('x-data-reads'), null, 'no data still says settling')
	assert.equal(page.headers.get('cf-cache-status'), 'HIT')
})
