import { expect, it, vi } from 'vitest'
import { appPlugin } from '../src/app-plugin.ts'

const disk = vi.hoisted(() => ({ files: ['a.ts'], gate: Promise.resolve() }))
vi.mock('../src/data-files.ts', () => ({
	// Read now, handed over once the gate opens
	findDataFiles: async () => {
		const { files } = disk
		await disk.gate
		return files
	},
}))

it('knows what was loaded last when an older load finishes after it', async () => {
	const plugin = appPlugin(() => undefined)
	const configResolved = plugin.configResolved as (config: object) => void
	configResolved({
		root: '/app',
		environments: { client: { optimizeDeps: { entries: ['src/pages/**/*.*'] } } },
	})
	const load = () => (plugin.load as (id: string) => Promise<string>)('\0virtual:stet/data')
	const invalidateModule = vi.fn()
	const update = () =>
		(plugin.hotUpdate as (this: object, options: object) => Promise<unknown>).call(
			{ environment: { moduleGraph: { getModuleById: () => ({}), invalidateModule } } },
			{ file: '/app/src/a.ts', modules: [] },
		)

	let open = () => {}
	disk.gate = new Promise((resolve) => (open = resolve))
	const older = load()
	disk.gate = Promise.resolve()
	disk.files = ['a.ts', 'b.ts']
	await load()
	open()
	await older

	// Back to what the older load read, while what is served lists both
	disk.files = ['a.ts']
	await update()
	expect(invalidateModule).toHaveBeenCalled()
})
