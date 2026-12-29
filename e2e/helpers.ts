import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

process.loadEnvFile(new URL('./.env', import.meta.url))

export { sleep }
export const APP = process.env.APP_URL!
export const SOURCE = process.env.SOURCE_URL!
const admin = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` }

export const freshKey = (prefix: string) => `${prefix}-${randomBytes(4).toString('hex')}`

export async function source(path: string, body?: unknown) {
	const response = await fetch(`${SOURCE}/admin/${path}`, {
		method: body ? 'POST' : 'GET',
		headers: admin,
		body: body ? JSON.stringify(body) : null,
	})
	assert.equal(response.status, 200, `source /admin/${path}`)
	return response.json() as Promise<any>
}

export const healthy = () => source('config', { fail: null, latency: 0, limit: 1000 })

/** Source calls for a key, such as `product:tee`. */
export const calls = async (key: string): Promise<number> => (await source('calls'))[key] ?? 0

export async function get(path: string, headers: Record<string, string> = {}) {
	const response = await fetch(`${APP}${path}`, {
		headers: { accept: 'text/html', ...headers },
		redirect: 'manual',
	})
	const body = await response.text()
	return {
		status: response.status,
		body,
		headers: response.headers,
		cache: response.headers.get('cf-cache-status'),
		cacheControl: response.headers.get('cache-control'),
		// Present in both the HTML (flight data) and the RSC payload
		renderedAt: /data-at(?:="|\\?":)(\d+)/.exec(body)?.[1],
		version: /data-version(?:=|\\?":)\\?"([\w-]+)/.exec(body)?.[1],
		price: (handle?: string) => {
			const testid = handle ? `price-${handle}` : 'price'
			const found = new RegExp(`data-testid="${testid}">Price: (?:<!-- -->)?(\\d+)`).exec(body)?.[1]
			return found ? Number(found) : undefined
		},
	}
}

export const rsc = (route: string, query = '') =>
	`/RSC/R${route}.txt?query=${encodeURIComponent(query)}`

export async function webhook(payload: unknown, secret = process.env.WEBHOOK_SECRET!) {
	const body = JSON.stringify(payload)
	const response = await fetch(`${APP}/webhooks/shop`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'X-Shopify-Hmac-Sha256': createHmac('sha256', secret).update(body).digest('base64'),
		},
		body,
	})
	await response.body?.cancel()
	return response.status
}

export async function revalidator() {
	const response = await fetch(`${APP}/admin/revalidate`, { headers: admin })
	assert.equal(response.status, 200, 'revalidator stats')
	return response.json() as Promise<{ calls: number; pending: number }>
}

export async function revalidate(tags: string[]) {
	const response = await fetch(`${APP}/admin/revalidate`, {
		method: 'POST',
		headers: admin,
		body: JSON.stringify({ tags }),
	})
	assert.equal(response.status, 202, 'revalidate')
}

async function postPurge(body: { tags: string[]; evict?: boolean }) {
	const response = await fetch(`${APP}/admin/purge-data`, {
		method: 'POST',
		headers: admin,
		body: JSON.stringify(body),
	})
	assert.equal(response.status, 204, 'purge')
}

export const purgeData = (tags: string[]) => postPurge({ tags })

/** Empties the caches as Cloudflare might, without removing anything. */
export const evictData = (tags: string[]) => postPurge({ tags, evict: true })

// For a while after a deploy, gateway and App can be on different versions, and
// pages are then deliberately not cached
export async function rolledOut() {
	for (let inARow = 0, i = 0; inARow < 20; i++) {
		assert.ok(i < 120, 'the deployment never settled')
		const page = await get(`/products/${freshKey('rollout')}`)
		inARow = page.cache === 'MISS' ? inARow + 1 : 0
		await sleep(500)
	}
}

export async function until<T>(
	what: string,
	seconds: number,
	read: () => Promise<T>,
	done: (value: T) => boolean,
) {
	const deadline = Date.now() + seconds * 1000
	for (;;) {
		const value = await read()
		if (done(value)) {
			return value
		}
		assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
		await sleep(1000)
	}
}
