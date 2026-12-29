import { cache, DurableObject, WorkerEntrypoint } from 'cloudflare:workers'

type State = { value: number; calls: number; fail: boolean; conditional: number }
type Props = { key: string; control: string; version?: string }

const INITIAL: State = { value: 1, calls: 0, fail: false, conditional: 0 }

export class Source extends DurableObject<Env> {
	state() {
		return this.ctx.storage.kv.get<State>('state') ?? INITIAL
	}
	patch(patch: Partial<State>) {
		const next = { ...this.state(), ...patch }
		this.ctx.storage.kv.put('state', next)
		return next
	}
	load(conditional: boolean) {
		const state = this.state()
		return this.patch({
			calls: state.calls + 1,
			conditional: state.conditional + (conditional ? 1 : 0),
		})
	}
}

export class Data extends WorkerEntrypoint<Env, Props> {
	async fetch(request: Request) {
		const { key, control } = this.ctx.props
		const ifNoneMatch = request.headers.get('If-None-Match')
		const state = await this.env.SOURCE.getByName(key).load(ifNoneMatch !== null)
		if (state.fail) {
			return new Response('source down', {
				status: 503,
				headers: { 'Cache-Control': 'no-store' },
			})
		}
		const headers = {
			'Cache-Control': control,
			'Cache-Tag': `key:${key}`,
			ETag: `"${state.value}"`,
			'X-Tags': `key:${key}`,
		}
		if (ifNoneMatch?.includes(`"${state.value}"`)) {
			return new Response(null, { status: 304, headers })
		}
		return Response.json(
			{ value: state.value, renderedBy: this.env.VERSION.id },
			{ headers },
		)
	}
	invalidate(tags: Array<string>) {
		return cache.invalidate({ tags })
	}
	purge(tags: Array<string>) {
		return cache.purge({ tags })
	}
}

export default {
	async fetch(request, env, ctx) {
		// Every route writes, purges or fills the cache
		if (
			!env.PROBE_TOKEN ||
			request.headers.get('Authorization') !== `Bearer ${env.PROBE_TOKEN}`
		) {
			return new Response('Unauthorized', { status: 401 })
		}
		const url = new URL(request.url)
		const key = url.searchParams.get('key') ?? 'default'
		const source = env.SOURCE.getByName(key)

		switch (url.pathname) {
			case '/set':
				return Response.json(
					await source.patch(JSON.parse(url.searchParams.get('patch') ?? '{}')),
				)
			case '/invalidate':
				return Response.json(
					await ctx.exports.Data({
						props: { key: '', control: '' },
					}).invalidate([`key:${key}`]),
				)
			case '/purge':
				return Response.json(
					await ctx.exports.Data({
						props: { key: '', control: '' },
					}).purge([`key:${key}`]),
				)
			case '/data': {
				const props: Props = {
					key,
					control: url.searchParams.get('control') ?? 'public, max-age=60',
				}
				if (url.searchParams.has('versioned')) {
					props.version = env.VERSION.id
				}
				const response = await ctx.exports
					.Data({ props })
					.fetch('https://data.internal/')
				const body = await response.text()
				const state = await source.state()
				return Response.json({
					status: response.status,
					cache: response.headers.get('Cf-Cache-Status'),
					age: response.headers.get('Age'),
					tag: response.headers.get('Cache-Tag'),
					xTags: response.headers.get('X-Tags'),
					body,
					calls: state.calls,
					conditional: state.conditional,
					gateway: env.VERSION.id.slice(0, 8),
				})
			}
		}
		return new Response('Not found', { status: 404 })
	},
} satisfies ExportedHandler<Env>
