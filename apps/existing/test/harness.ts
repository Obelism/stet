// Builds the app and runs the untouched output in Miniflare, with a fake CMS
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

// Its notes on the config, at every start
process.env.WRANGLER_LOG ??= 'error'

const app = fileURLToPath(new URL('..', import.meta.url))
const dist = join(app, 'dist/server')

export const ORIGIN = 'https://app.example'
export const TOKEN = 'publish-token'

/** As on a machine that never signed in: no Cloudflare variables, an empty home. */
export function build() {
	rmSync(join(app, 'dist'), { recursive: true, force: true })
	const home = mkdtempSync(join(tmpdir(), 'stet-existing-'))
	const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home }
	try {
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			[join(app, '../../node_modules/waku/dist/cli.js'), 'build'],
			{ cwd: app, env, encoding: 'utf8' },
		)
		return { status, output: stdout + stderr, env }
	} finally {
		rmSync(home, { recursive: true, force: true })
	}
}

export const isPrerendered = (path: string) =>
	existsSync(join(app, 'dist/public', path, 'index.html'))

export const builtConfig = () => JSON.parse(readFileSync(join(dist, 'wrangler.json'), 'utf8'))

/** The CMS: a page has a version, which a test raises to publish a change. */
function createCms() {
	const cms = {
		versions: new Map<string, number>(),
		asked: 0,
		down: false,
		delayMs: 0,
		gone: new Set<string>(),
		broken: new Set<string>(),
		moved: new Map<string, string>(),
		text: (path: string) => `text ${cms.versions.get(path) ?? 1} of ${path}`,
		async answer(url: URL) {
			cms.asked++
			const path = url.searchParams.get('path')!
			await sleep(cms.delayMs, undefined, { ref: false })
			if (cms.down) {
				return new Response('Down', { status: 500 })
			}
			const body = url.searchParams.has('draft') ? `draft of ${path}` : cms.text(path)
			const [gone, movedTo] = [cms.gone.has(path), cms.moved.get(path)]
			const broken = cms.broken.has(path)
			return Response.json({ title: `Page ${path}`, body, gone, movedTo, broken })
		},
	}
	return cms
}

type Entry = { entrypoint: string; url: string; body: string }

export async function start() {
	const cms = createCms()
	const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
	const modules = readdirSync(dist, { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.js'))
		.map((file) => ({ type: 'ESModule' as const, path: join(dist, file) }))
	const simulation = readFileSync(new URL('simulated-cache.js', import.meta.url), 'utf8')
	const mf = new Miniflare({
		...convertV4MiniflareOptions({
			workers: [
				{
					...workerOptions,
					name: 'stet-existing',
					modulesRoot: dist,
					modules: [
						{ type: 'ESModule', path: join(dist, '__simulation.js'), contents: simulation },
						...modules,
					],
					bindings: { ...(workerOptions.bindings as object), PUBLISH_TOKEN: TOKEN, TEST_ECHO: '1' },
					outboundService: (request) => cms.answer(new URL(request.url)),
				},
			],
		}),
		// The Worker's own logs, to read with RUNTIME_LOGS=1
		handleStructuredLogs: ({ message }) => {
			if (process.env.RUNTIME_LOGS) {
				console.log(message)
			}
		},
	})
	await mf.ready

	async function send(
		path: string,
		init: { method?: string; headers?: object; body?: string; redirect?: 'manual' } = {},
	) {
		const response = await mf.dispatchFetch(ORIGIN + path, {
			...init,
			// What Cloudflare adds, and Waku takes for production
			headers: { 'cf-visitor': '{"scheme":"https"}', accept: 'text/html', ...init.headers },
		})
		return {
			status: response.status,
			headers: response.headers,
			body: await response.text(),
		}
	}

	async function state() {
		const response = await mf.dispatchFetch(`${ORIGIN}/__simulation/state`)
		return (await response.json()) as {
			stored: Entry[]
			ever: Entry[]
			calls: { invalidate: number; purge: number }
			refreshing: number
		}
	}

	return {
		cms,
		send,
		state,
		async publish(path: string) {
			cms.versions.set(path, (cms.versions.get(path) ?? 1) + 1)
			const { status } = await send('/api/publish', {
				method: 'POST',
				headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
				body: JSON.stringify({ paths: [path] }),
			})
			if (status !== 202) {
				throw new Error(`Publish answered ${status}`)
			}
		},
		/** Makes what an entrypoint has stored older. */
		age: (entrypoint: string, seconds: number) =>
			mf.dispatchFetch(`${ORIGIN}/__simulation/age?entrypoint=${entrypoint}&seconds=${seconds}`),
		/** As a location that never had it: neither cached data nor a fallback copy. */
		async forgetData() {
			await mf.dispatchFetch(`${ORIGIN}/__simulation/evict?entrypoint=Data`)
			const kv = await mf.getKVNamespace('DATA_FALLBACK')
			for (const { name } of (await kv.list()).keys) {
				await kv.delete(name)
			}
		},
		async fallbackCopies() {
			const kv = await mf.getKVNamespace('DATA_FALLBACK')
			const { keys } = await kv.list()
			return Promise.all(keys.map(({ name }) => kv.get(name)))
		},
		async idle() {
			while ((await state()).refreshing) {
				await sleep(50)
			}
		},
		stop: () => mf.dispose(),
	}
}

export type App = Awaited<ReturnType<typeof start>>
