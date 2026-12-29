import { WorkerEntrypoint } from 'cloudflare:workers'

type Target = { fetch(request: Request | string): Promise<Response> }
type ProbeEnv = { PROBE_TOKEN: string; APP?: Target; DYNAMIC?: Target }

const BODY = 'x'.repeat(20_000)

/** The data center this code runs in, not the one the visitor reached. */
async function colo() {
	const trace = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text()
	return /^colo=(\w+)$/m.exec(trace)?.[1] ?? '?'
}

/** Stands for Stet's `App`: a cached page. */
export class App extends WorkerEntrypoint {
	override async fetch() {
		return new Response(BODY, {
			headers: { 'Cache-Control': 'public, max-age=3600', 'X-App-Colo': await colo() },
		})
	}
}

/** Stands for a page without a policy. */
export class Dynamic extends WorkerEntrypoint {
	override async fetch() {
		return new Response(BODY, { headers: { 'Cache-Control': 'no-store' } })
	}
}

/** Stands for Stet's gateway, which is not cached. */
export default {
	async fetch(request, env, ctx) {
		if (!env.PROBE_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.PROBE_TOKEN}`) {
			return new Response('Unauthorized', { status: 401 })
		}
		const { pathname, search } = new URL(request.url)
		const exported = ctx.exports as unknown as { App(o: object): Target; Dynamic(o: object): Target }
		switch (pathname) {
			case '/where':
				return new Response(await colo())
			case '/page':
				return (env.APP ?? exported.App({ props: {} })).fetch(`https://page.internal/${search}`)
			case '/dynamic':
				return (env.DYNAMIC ?? exported.Dynamic({ props: {} })).fetch('https://page.internal/')
		}
		return new Response('Not found', { status: 404 })
	},
} satisfies ExportedHandler<ProbeEnv>
