import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { WranglerConfig } from '../src/fill-config.ts'
import { report } from '../src/report.ts'
import { stet } from '../src/vite.ts'

type Options = { config: (config: WranglerConfig) => void }
const cloudflare = vi.hoisted(() =>
	vi.fn<(options: Options) => object[]>(() => [{ name: 'cloudflare' }]),
)
vi.mock('../src/cloudflare-module.ts', () => ({ cloudflare }))

// Not exported by Waku: a new version that changes it has to fail here
const { environmentsPlugin } = (await import(
	new URL('../../../node_modules/waku/dist/lib/vite-plugins/environments.js', import.meta.url).href
)) as { environmentsPlugin: (config: object) => object }

let root: string
beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'stet-src-dir-'))
	await mkdir(join(root, 'app'))
	await writeFile(join(root, 'app/stet.ts'), 'export default { images: { sources: [] } }')
	await writeFile(join(root, 'wrangler.jsonc'), '{ "name": "a" }')
})
afterAll(async () => {
	vi.restoreAllMocks()
	await rm(root, { recursive: true })
})

it('finds the images of a static app in a `srcDir` of its own when it builds', async () => {
	vi.spyOn(process, 'cwd').mockReturnValue(root)
	const plugins = stet({ static: true }).plugins.flat() as {
		name: string
		config?: (config: object) => Promise<void>
	}[]
	const waku = environmentsPlugin({ srcDir: 'app', distDir: 'dist', basePath: '/', rscBase: 'RSC' })
	// Waku nests the plugins of the app, and puts its own after them
	await plugins.find(({ name }) => name === 'stet:src-dir')!.config!({ plugins: [[plugins, waku]] })
	const names = plugins.map(({ name }) => name)
	expect(names.indexOf('stet:src-dir')).toBeLessThan(names.indexOf('cloudflare'))
	const config: WranglerConfig = {}
	cloudflare.mock.calls[0]![0].config(config)
	expect(config.exports).toHaveProperty('Images')
	expect(config.cache?.enabled).toBe(true)
})

it('finds them for `npx @obelism/stet config` too', async () => {
	const vite = stet({ static: true })
	expect((await report(root, { srcDir: 'app', vite }, undefined)).text).toContain('"Images"')
	expect((await report(root, { vite }, undefined)).text).not.toContain('"Images"')
})
