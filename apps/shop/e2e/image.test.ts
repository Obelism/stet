// What of the image route needs Cloudflare. Reads only, and needs no secrets:
//   SHOP_URL=https://… node --test e2e/image.test.ts
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const APP = process.env.SHOP_URL!
assert.ok(APP, 'Set SHOP_URL to the address the Worker is deployed at')

const ACCEPT = {
	'image/avif': 'image/avif,image/webp,*/*',
	'image/webp': 'image/webp,*/*',
	'image/jpeg': '*/*',
}

let source: string

before(async () => {
	const html = await (await fetch(`${APP}/`)).text()
	// Shopify's: its versions reach the cache, and it picks the format itself
	const found = /src="\/_image\?url=(https%3A%2F%2Fcdn\.shopify\.com[^&"]+)/.exec(html)
	source = decodeURIComponent(found![1]!)
})

const path = (url: string) => `/_image?url=${encodeURIComponent(url)}&w=640`

async function get(target: string, accept: string) {
	const response = await fetch(`${APP}${target}`, { headers: { accept }, redirect: 'manual' })
	const body = new Uint8Array(await response.arrayBuffer())
	return { status: response.status, headers: response.headers, body }
}

/** What the bytes are, whatever the header says. */
function sniff(body: Uint8Array) {
	const text = Buffer.from(body.subarray(0, 12)).toString('latin1')
	if (text.slice(4, 12) === 'ftypavif') return 'image/avif'
	if (text.slice(8, 12) === 'WEBP') return 'image/webp'
	return body[0] === 0xff && body[1] === 0xd8 ? 'image/jpeg' : 'unknown'
}

test('each client gets a format it accepts, also when asked at once', async () => {
	// A version of its own, so the first round is cold, at the source too
	const cold = new URL(source)
	cold.searchParams.set('v', String(Date.now()))
	for (let round = 0; round < 2; round++) {
		await Promise.all(
			Object.entries(ACCEPT).map(async ([type, accept]) => {
				const { status, headers, body } = await get(path(cold.href), accept)
				assert.equal(status, 200)
				assert.equal(headers.get('content-type'), sniff(body))
				// The source may find JPEG the smaller one for a WebP client
				if (type !== 'image/webp') assert.equal(sniff(body), type, accept)
				else assert.match(sniff(body), /^image\/(webp|jpeg)$/)
			}),
		)
	}
})

test('a repeat is a cache hit, a client without AVIF never gets it', async () => {
	await get(path(source), ACCEPT['image/avif'])
	let again = await get(path(source), ACCEPT['image/avif'])
	for (let i = 0; i < 10 && again.headers.get('cf-cache-status') !== 'HIT'; i++) {
		await sleep(1000)
		again = await get(path(source), ACCEPT['image/avif'])
	}
	assert.equal(again.headers.get('cf-cache-status'), 'HIT')
	for (const accept of ['image/webp,*/*', '*/*', 'image/avif;q=0,image/webp']) {
		assert.notEqual((await get(path(source), accept)).headers.get('content-type'), 'image/avif')
	}
})
