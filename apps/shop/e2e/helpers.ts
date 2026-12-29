import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFlight } from './flight.ts'

process.loadEnvFile(new URL('./.env', import.meta.url))

export { sleep }
export const APP = process.env.SHOP_URL!
assert.ok(APP, 'Set SHOP_URL in e2e/.env, see e2e/.env.example')
const secret = process.env.SHOPIFY_WEBHOOK_SECRET!

export async function get(path: string, headers: Record<string, string> = {}) {
	const response = await fetch(`${APP}${path}`, { headers, redirect: 'manual' })
	const body = await response.text()
	return {
		status: response.status,
		body,
		// Without scripts, which carry the payload and JSON-LD
		html: body.replace(/<script\b[\s\S]*?<\/script>/g, ''),
		cache: response.headers.get('cf-cache-status'),
		cacheControl: response.headers.get('cache-control'),
		from: origin(response),
	}
}

/** Where an answer came from: the page cache, the location, and the data it was built from. */
const origin = (response: Response) => ({
	cache: response.headers.get('cf-cache-status'),
	age: response.headers.get('age'),
	colo: response.headers.get('cf-ray')?.split('-')[1],
	data: response.headers.get('x-data-reads'),
})

const amount = (found?: string) => (found ? Number(found.replaceAll(',', '')) : undefined)

/** The price on the card of a product, on the home or a collection page. */
export const cardPrice = (html: string, handle: string) =>
	amount(
		new RegExp(
			`href="/products/${handle}\\?[^"]*">[^<]*</a></h3>[\\s\\S]{0,300}?\\$([\\d,]+\\.\\d{2})`,
		).exec(html)?.[1],
	)

/** The `updatedAt` of the data a product page, or the card of a product, was built from. */
export function updatedAt(html: string, handle: string) {
	const element =
		new RegExp(`<[^>]*data-numbers-id="product_card_${handle}"[^>]*>`).exec(html)?.[0] ??
		/<h1[^>]*>/.exec(html)?.[0]
	return /data-updated-at="([^"]+)"/.exec(element ?? '')?.[1]
}

export const hasCard = (html: string, handle: string) =>
	new RegExp(`href="/products/${handle}[?"]`).test(html)

/** The price of the selected variant on a product page. */
export const productPrice = (html: string) =>
	amount(/<span class="_price_[a-z0-9]+_\d+">\$([\d,]+\.\d{2})</.exec(html)?.[1])

export async function webhook(topic: string, resourceId: string, handle: string) {
	const body = JSON.stringify({
		id: Number(resourceId.split('/').pop()),
		admin_graphql_api_id: resourceId,
		handle,
	})
	const response = await fetch(`${APP}/api/webhooks/shopify`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'X-Shopify-Topic': topic,
			'X-Shopify-Hmac-Sha256': createHmac('sha256', secret).update(body).digest('base64'),
		},
		body,
	})
	await response.body?.cancel()
	assert.equal(response.status, 202, `webhook ${topic}`)
}

const authorization = (purpose: 'stats' | 'revalidate-content') => ({
	Authorization: `Bearer ${createHmac('sha256', secret).update(purpose).digest('hex')}`,
})

/** Has the pages of `host` and every other one read Content again. */
export async function revalidateContent(host: string) {
	const response = await fetch(`${host}/api/revalidate-content`, {
		method: 'POST',
		headers: authorization('revalidate-content'),
	})
	assert.equal(response.status, 202, 'revalidate content')
}

export async function stats() {
	const response = await fetch(`${APP}/api/stats`, { headers: authorization('stats') })
	assert.equal(response.status, 200, 'stats')
	return (await response.json()) as {
		calls: Record<string, number>
		revalidation: { calls: number; pending: number }
	}
}

export async function inParallel<T>(items: T[], size: number, run: (item: T) => Promise<void>) {
	const queue = [...items]
	await Promise.all(
		Array.from({ length: size }, async () => {
			for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
				await run(item)
			}
		}),
	)
}

/** Waits until it holds, and says how long that took since `start`. */
export async function until(
	what: string,
	seconds: number,
	done: () => Promise<boolean>,
	start = Date.now(),
) {
	const deadline = Date.now() + seconds * 1000
	while (!(await done())) {
		assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
		await sleep(250)
	}
	return Date.now() - start
}

/** Waits for both passes of earlier webhooks, so one test does not purge for the next. */
export const idle = () =>
	until('the revalidator to finish', 600, async () => (await stats()).revalidation.pending === 0)

/** Puts the pages in the cache, so a test sees them being invalidated. */
export async function warm(paths: string[]) {
	await idle()
	await inParallel(paths, 8, async (path) => {
		await until(`${path} to be cached`, 30, async () => (await get(path)).cache === 'HIT')
	})
}

/** The product the price test changes. */
const WATCHED = 'forest-road'

/** What an old answer showed, and where it came from. */
function evidence(path: string, view: { html: string; from: object; status?: number }) {
	const product = path.startsWith('/products/')
	return {
		status: view.status,
		listed: product ? undefined : hasCard(view.html, WATCHED),
		price: product ? productPrice(view.html) : cardPrice(view.html, WATCHED),
		updatedAt: updatedAt(view.html, WATCHED),
		...view.from,
	}
}

/** How long a change is followed after it last first appeared somewhere. */
const HOLD_S = 20

export type View = Awaited<ReturnType<typeof get>>
export type Flight = ReturnType<typeof readFlight>

/** What a client navigation to the page gets. */
export async function navigation(path: string) {
	const response = await fetch(`${APP}/RSC/R${path === '/' ? '/_root' : path}.txt?query=`)
	const flight = readFlight(Buffer.from(await response.arrayBuffer()))
	// Also for what is missing. Without this a broken payload would list nothing
	assert.equal(response.status, 200, `navigation to ${path}`)
	assert.match(flight.html, /<main[\s\S]*<footer/, `navigation to ${path}`)
	return { ...flight, from: origin(response) }
}

/** A page, as a visit and as a client navigation show the change. */
export type Surface = {
	path: string
	html: (page: View) => boolean
	rsc: (flight: Flight) => boolean
}

/**
 * Follows a page from the webhook until a while after the change appeared on it.
 * From the first time either shows it, neither may show anything else.
 */
async function follow({ path, html, rsc }: Surface, start: number) {
	const first: { html?: number; rsc?: number } = {}
	const back: string[] = []
	const at = () => +((Date.now() - start) / 1000).toFixed(1)
	const see = (kind: 'html' | 'rsc', shows: boolean, view: Parameters<typeof evidence>[1]) => {
		if (shows) {
			first[kind] ??= at()
		} else if (first.html !== undefined || first.rsc !== undefined) {
			back.push(JSON.stringify({ kind, at: at(), ...evidence(path, view) }))
		}
	}
	const end = () => {
		const appeared = [first.html, first.rsc].filter((time) => time !== undefined)
		return appeared.length < 2 ? 90 : Math.max(...appeared) + HOLD_S
	}
	while (at() < end()) {
		const page = await get(path)
		see('html', html(page), page)
		const flight = await navigation(path)
		see('rsc', rsc(flight), flight)
		await sleep(first.rsc === undefined ? 250 : 1000)
	}
	return { first, back }
}

/** What Shopify itself answered meanwhile, so what it does can be told from what we do. */
async function followShopify(shows: () => Promise<boolean>, start: number, done: () => boolean) {
	let first: number | undefined
	let old: number | undefined
	const reverts: string[] = []
	while (!done()) {
		const at = Math.round((Date.now() - start) / 1000)
		if (await shows()) {
			first ??= at
			if (old !== undefined) {
				reverts.push(`${old}-${at}`)
				old = undefined
			}
		} else if (first !== undefined) {
			old ??= at
		}
		await sleep(first === undefined ? 250 : 1000)
	}
	return { first, reverts }
}

/** Every surface has to show the change, and not the old state after it. */
export async function freshness(
	name: string,
	send: () => Promise<void>,
	shopify: () => Promise<boolean>,
	surfaces: Record<string, Surface>,
) {
	const start = Date.now()
	await send()
	const entries = Object.entries(surfaces)
	let followed = false
	const [seen, source] = await Promise.all([
		Promise.all(entries.map(([, surface]) => follow(surface, start))).finally(
			() => (followed = true),
		),
		followShopify(shopify, start, () => followed),
	])

	console.log(
		`${name}, seconds after the webhook`,
		JSON.stringify(Object.fromEntries(entries.map(([surface], i) => [surface, seen[i]!.first]))),
	)
	// What Shopify does itself, to tell it from what we do
	console.log(`${name}, Shopify itself`, JSON.stringify(source))

	for (const [i, [surface]] of entries.entries()) {
		const { first, back } = seen[i]!
		for (const kind of ['html', 'rsc'] as const) {
			assert.ok((first[kind] ?? Infinity) <= 90, `${name}: never on ${surface} ${kind}`)
		}
		assert.deepEqual(back, [], `${name}: ${surface} old again, seconds after the webhook`)
	}
}
