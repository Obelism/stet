import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'

type Config = {
	limit: number
	windowSeconds: number
	latency: number
	fail: '500' | 'errors' | null
}

type Window = { used: number; resetAt: number }

/** What an answer says: a price, and when it became so. */
type State = { price: number | null; updatedAt: number }

/** An eventually consistent source: old and new answers take turns for a while. */
type Price = State & { was?: State; until?: number; reads?: number; every?: number }

const DEFAULTS: Config = { limit: 1000, windowSeconds: 60, latency: 0, fail: null }
const DEFAULT_PRICE = 10

export class Shop extends DurableObject {
	config(): Config {
		return this.ctx.storage.kv.get<Config>('config') ?? DEFAULTS
	}

	configure({ used, ...patch }: Partial<Config> & { used?: number }) {
		const config = { ...this.config(), ...patch }
		this.ctx.storage.kv.put('config', config)
		if (patch.limit !== undefined || used !== undefined) {
			const resetAt = Math.ceil(Date.now() / 1000 + config.windowSeconds) * 1000
			this.ctx.storage.kv.put<Window>('window', { used: used ?? 0, resetAt })
		}
		return config
	}

	/** A price of `null` takes the product away. */
	setPrice(handle: string, price: number | null, alternate = 0, every = 1) {
		const { price: before, updatedAt: since } = this.stored(handle)
		const next = { price, updatedAt: Date.now() }
		this.ctx.storage.kv.put<Price>(
			`price:${handle}`,
			alternate
				? {
						...next,
						was: { price: before, updatedAt: since },
						until: Date.now() + alternate * 1000,
						reads: 0,
						every,
					}
				: next,
		)
	}

	private stored(handle: string) {
		return (
			this.ctx.storage.kv.get<Price>(`price:${handle}`) ?? { price: DEFAULT_PRICE, updatedAt: 0 }
		)
	}

	/** While alternating, `every` old answers, then as many new ones, and so on. */
	price(handle: string): State {
		const stored = this.stored(handle)
		const { price, updatedAt } = stored
		if (!stored.until || Date.now() >= stored.until) {
			return { price, updatedAt }
		}
		this.ctx.storage.kv.put<Price>(`price:${handle}`, { ...stored, reads: stored.reads! + 1 })
		return Math.floor(stored.reads! / stored.every!) % 2 ? { price, updatedAt } : stored.was!
	}

	calls() {
		return Object.fromEntries(
			[...this.ctx.storage.kv.list<number>({ prefix: 'calls:' })].map(([key, count]) => [
				key.slice('calls:'.length),
				count,
			]),
		)
	}

	private count(key: string) {
		const name = `calls:${key}`
		this.ctx.storage.kv.put(name, (this.ctx.storage.kv.get<number>(name) ?? 0) + 1)
	}

	take(key: string) {
		const config = this.config()
		let window = this.ctx.storage.kv.get<Window>('window')
		if (!window || Date.now() >= window.resetAt) {
			const resetAt = Math.ceil(Date.now() / 1000 + config.windowSeconds) * 1000
			window = { used: 0, resetAt }
		}
		const allowed = window.used < config.limit
		if (allowed) {
			window.used++
		} else {
			this.count('rejected')
		}
		this.count(key)
		this.ctx.storage.kv.put('window', window)
		return {
			allowed,
			latency: config.latency,
			fail: config.fail,
			headers: {
				'X-RateLimit-Limit': String(config.limit),
				'X-RateLimit-Remaining': String(Math.max(0, config.limit - window.used)),
				'X-RateLimit-Reset': String(window.resetAt / 1000),
			},
		}
	}
}

const shop = (env: Env) => env.SHOP.getByName('shop')

async function product(env: Env, handle: string) {
	if (handle.startsWith('missing')) {
		return null
	}
	const { price, updatedAt } = await shop(env).price(handle)
	return price === null ? null : { handle, title: `Product ${handle}`, price, updatedAt }
}

/** Only reachable through a service binding, so reads need no token. */
export class Storefront extends WorkerEntrypoint<Env> {
	override async fetch(request: Request) {
		const [, kind, id] = new URL(request.url).pathname.split('/')
		if (!id || (kind !== 'products' && kind !== 'collections')) {
			return new Response('Not found', { status: 404 })
		}
		const handle = decodeURIComponent(id)
		const { allowed, latency, fail, headers } = await shop(this.env).take(
			`${kind === 'products' ? 'product' : 'collection'}:${handle}`,
		)
		if (!allowed) {
			return new Response('Too many requests', { status: 429, headers })
		}
		if (latency) {
			await new Promise((resolve) => setTimeout(resolve, latency))
		}
		if (fail === '500') {
			return new Response('Internal error', { status: 500, headers })
		}
		if (fail === 'errors') {
			return Response.json({ errors: [{ message: 'Something went wrong' }] }, { headers })
		}
		const data =
			kind === 'products'
				? { product: await product(this.env, handle) }
				: {
						collection: {
							id: handle,
							title: `Collection ${handle}`,
							products: await Promise.all(
								[handle, `${handle}-mug`].map((item) => product(this.env, item)),
							),
						},
					}
		return Response.json({ data }, { headers })
	}
}

async function isAdmin(request: Request, token: string) {
	const given = request.headers.get('Authorization') ?? ''
	const [a, b] = await Promise.all(
		[given, `Bearer ${token}`].map((value) =>
			crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
		),
	)
	return !!token && crypto.subtle.timingSafeEqual(a!, b!)
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url)
		if (!pathname.startsWith('/admin/')) {
			return new Response('Not found', { status: 404 })
		}
		if (!(await isAdmin(request, env.ADMIN_TOKEN))) {
			return new Response('Unauthorized', { status: 401 })
		}
		if (request.method === 'GET' && pathname === '/admin/calls') {
			return Response.json(await shop(env).calls())
		}
		if (request.method === 'POST' && pathname === '/admin/price') {
			const { handle, price, alternate, every } = await request.json<{
				handle: string
				price: number | null
				alternate?: number
				every?: number
			}>()
			await shop(env).setPrice(handle, price, alternate, every)
			return Response.json({ handle, price })
		}
		if (request.method === 'POST' && pathname === '/admin/config') {
			return Response.json(await shop(env).configure(await request.json()))
		}
		return new Response('Not found', { status: 404 })
	},
} satisfies ExportedHandler<Env>
