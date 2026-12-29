import { expect, it, vi } from 'vitest'
import { pagesPlugin } from '../src/page-plugin.ts'

const disk = vi.hoisted(() => ({ maxAge: 1, gate: Promise.resolve() }))
vi.mock('node:fs/promises', () => ({
	readdir: async () => ['a.tsx'],
	// Read now, handed over once the gate opens
	readFile: async () => {
		const code = `export const pageCache = { maxAge: ${disk.maxAge}, swr: 1 }\nexport const getConfig = async () => ({ render: 'dynamic' })`
		await disk.gate
		return code
	},
}))

it('knows what was loaded last when an older load finishes after it', async () => {
	const plugin = pagesPlugin()
	const configResolved = plugin.configResolved as (config: object) => void
	configResolved({
		root: '/app',
		environments: { client: { optimizeDeps: { entries: ['src/pages/**/*.*'] } } },
	})
	const load = () =>
		(plugin.load as (this: object, id: string) => Promise<string>).call(
			{ warn: () => {} },
			'\0virtual:stet/pages',
		)
	const invalidateModule = vi.fn()
	const update = () =>
		(plugin.hotUpdate as (this: object, options: object) => Promise<unknown>).call(
			{ environment: { moduleGraph: { getModuleById: () => ({}), invalidateModule } } },
			{ file: '/app/src/pages/a.tsx', modules: [] },
		)

	let open = () => {}
	disk.gate = new Promise((resolve) => (open = resolve))
	const older = load()
	// Until it has read the file
	await new Promise((resolve) => setImmediate(resolve))
	disk.gate = Promise.resolve()
	disk.maxAge = 2
	await load()
	open()
	await older

	// Back to what the older load read, while what is served says 2
	disk.maxAge = 1
	await update()
	expect(invalidateModule).toHaveBeenCalled()
})
