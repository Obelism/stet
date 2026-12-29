import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appPlugin } from '../src/app-plugin.ts'
import { droppedChangesPlugin } from '../src/dropped-changes.ts'

let root: string
let server: ViteDevServer | undefined
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'stet-data-'))
	await mkdir(join(root, 'src/pages'), { recursive: true })
	await writeFile(join(root, 'src/lib.ts'), 'export const a = 1')
})
afterEach(async () => {
	await server?.close()
	server = undefined
	await rm(root, { recursive: true })
})

it('finds data that a second save right after the first added', async () => {
	let handled = () => {}
	const first = new Promise<void>((resolve) => (handled = resolve))
	server = await createServer({
		root,
		configFile: false,
		logLevel: 'silent',
		server: { middlewareMode: true, ws: false },
		environments: {
			client: { optimizeDeps: { entries: ['src/pages/**/*.*'], noDiscovery: true } },
		},
		plugins: [
			droppedChangesPlugin(),
			appPlugin(() => undefined),
			// Runs once the app's data has been looked at again
			{
				name: 'handled',
				hotUpdate() {
					if (this.environment.name === 'ssr') {
						handled()
					}
				},
			},
		],
	})
	const data = async () =>
		(await server!.environments.ssr.transformRequest('virtual:stet/data'))!.code
	expect(await data()).not.toContain('lib.ts')
	await vi.waitFor(() =>
		expect(server!.watcher.getWatched()[join(root, 'src')]).toContain('lib.ts'),
	)

	await writeFile(join(root, 'src/lib.ts'), 'export const a = 2')
	await first
	await writeFile(
		join(root, 'src/lib.ts'),
		"import { defineData } from '@obelism/stet'\nexport const a = 3",
	)
	await vi.waitFor(async () => expect(await data()).toContain('lib.ts'))
})
