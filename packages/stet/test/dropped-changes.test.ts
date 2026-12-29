import { EventEmitter } from 'node:events'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { droppedChangesPlugin } from '../src/dropped-changes.ts'

let root: string
let file: string
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'stet-saves-'))
	file = join(root, 'a.ts')
	await writeFile(file, 'export const n = 1')
})
afterEach(() => rm(root, { recursive: true }))

describe('a save that the watcher says nothing about', () => {
	let watcher: EventEmitter
	let changes: string[]

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		watcher = new EventEmitter()
		changes = []
		watcher.on('change', (path: string) => changes.push(path))
		const configure = droppedChangesPlugin().configureServer as (server: object) => void
		configure({ watcher })
	})
	afterEach(() => vi.useRealTimers())

	it.each(['change', 'add'])('is reported after a %s', async (event) => {
		watcher.emit(event, file)
		changes = []
		await writeFile(file, 'export const n = 2')
		vi.advanceTimersByTime(100)
		expect(changes).toEqual([file])
		// And nothing more once that one is handled
		vi.advanceTimersByTime(1000)
		expect(changes).toEqual([file])
	})

	it('is seen by its time when the content is back to what it was', async () => {
		watcher.emit('change', file)
		changes = []
		await utimes(file, new Date(), new Date(Date.now() + 1000))
		vi.advanceTimersByTime(100)
		expect(changes).toEqual([file])
	})

	it('is not made up', () => {
		watcher.emit('change', file)
		changes = []
		vi.advanceTimersByTime(1000)
		expect(changes).toEqual([])
	})

	it('leaves a removed file to the watcher', async () => {
		watcher.emit('change', file)
		changes = []
		await rm(file)
		vi.advanceTimersByTime(100)
		expect(changes).toEqual([])
	})

	it('is only looked for in source files', async () => {
		const image = join(root, 'a.png')
		await writeFile(image, '1')
		watcher.emit('change', image)
		changes = []
		await writeFile(image, '2')
		vi.advanceTimersByTime(100)
		expect(changes).toEqual([])
	})
})

describe('two saves right after each other in Vite', () => {
	let server: ViteDevServer
	afterEach(() => server.close())

	it('serves the second one', async () => {
		server = await createServer({
			root,
			configFile: false,
			logLevel: 'silent',
			server: { middlewareMode: true, ws: false },
			plugins: [droppedChangesPlugin()],
		})
		const served = async () =>
			(await server.environments.ssr.transformRequest('/a.ts'))!.code.match(/n = (\d)/)![1]
		await served()
		await vi.waitFor(() => expect(server.watcher.getWatched()[root]).toContain('a.ts'))

		await writeFile(file, 'export const n = 2')
		await vi.waitFor(async () => expect(await served()).toBe('2'), { interval: 1 })
		await writeFile(file, 'export const n = 3')
		await vi.waitFor(async () => expect(await served()).toBe('3'))
	})
})
