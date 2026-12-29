import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { droppedChangesPlugin } from '../src/dropped-changes.ts'
import { pagesPlugin } from '../src/page-plugin.ts'

const page = (maxAge: number) =>
	`export const pageCache = { maxAge: ${maxAge}, swr: 1 }\nexport const getConfig = async () => ({ render: 'dynamic' })\n`

let root: string
let server: ViteDevServer

const write = async (file: string, code: string) => {
	const path = join(root, file)
	await mkdir(dirname(path), { recursive: true })
	await writeFile(path, code)
}

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'stet-pages-'))
	// A `srcDir` of its own, as Waku passes it to Vite
	await write('app/pages/(shop)/a.tsx', page(1))
	for (const extension of ['jsx', 'js', 'mjs', 'cjs']) {
		await write(`app/pages/in-${extension}.${extension}`, page(1) + 'export default () => <p />\n')
	}
	server = await createServer({
		root,
		configFile: false,
		logLevel: 'silent',
		server: { middlewareMode: true, ws: false },
		environments: {
			client: { optimizeDeps: { entries: ['app/pages/**/*.*'], noDiscovery: true } },
		},
		plugins: [droppedChangesPlugin(), pagesPlugin()],
	})
})
afterAll(async () => {
	await server.close()
	await rm(root, { recursive: true })
})

const pages = async () =>
	(await server.environments.ssr.transformRequest('virtual:stet/pages'))!.code

const becomes = (check: (code: string) => void) =>
	vi.waitFor(async () => check(await pages()), { timeout: 10_000, interval: 100 })

it('reads the pages of every extension Waku takes', async () => {
	const code = await pages()
	for (const extension of ['jsx', 'js', 'mjs', 'cjs']) {
		expect(code).toContain(`"./pages/in-${extension}.${extension}":{"maxAge":1,"swr":1}`)
	}
})

/** The watcher says it is ready before it watches, and misses a write until then. */
const watched = (file: string) =>
	vi.waitFor(() =>
		expect(server.watcher.getWatched()[dirname(join(root, file))]).toContain(basename(file)),
	)

it('follows pages that are added, changed, broken and removed', async () => {
	await becomes((code) => expect(code).toContain('"./pages/(shop)/a.tsx":{"maxAge":1,"swr":1}'))

	await watched('app/pages/(shop)/a.tsx')
	await write('app/pages/(shop)/a.tsx', page(2))
	await becomes((code) => expect(code).toContain('"maxAge":2'))

	await write('app/pages/docs/[...path].tsx', page(3))
	await becomes((code) => expect(code).toContain('"./pages/docs/[...path].tsx":{"maxAge":3'))

	await write('app/pages/(shop)/a.tsx', page(2).replace('maxAge: 2', 'maxAge: life'))
	await expect
		.poll(() => pages().catch((error: Error) => error.message), { timeout: 10_000 })
		.toContain('app/pages/(shop)/a.tsx:1: `pageCache.maxAge` is not a literal')

	await write('app/pages/(shop)/a.tsx', page(4))
	await becomes((code) => expect(code).toContain('"maxAge":4'))

	await rm(join(root, 'app/pages/docs'), { recursive: true })
	await becomes((code) => expect(code).not.toContain('docs'))
}, 60_000)
