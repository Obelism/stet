import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { modulePlugin } from '../src/module-plugin.ts'
import { importLine, isWithin, sourcePath } from '../src/paths.ts'

function setup(command: 'serve' | 'build') {
	const plugin = modulePlugin((id) => id === '/app/src/worker.ts')
	;(plugin.configResolved as (config: object) => void)({ root: '/app', command })
	const module = { id: '/app/src/worker.ts' }
	const environment = {
		name: 'rsc',
		moduleGraph: { idToModuleMap: new Map([[module.id, module]]), invalidateModule: () => {} },
	}
	const transform = (code: string, id: string, name = 'rsc') =>
		(plugin.transform as (code: string, id: string) => { code: string } | undefined).call(
			{ environment: { ...environment, name } },
			code,
			id,
		)?.code
	const update = (file: string, type = 'update') =>
		(plugin.hotUpdate as (options: object) => unknown).call(
			{ environment },
			{ file, type, modules: [{}] },
		)
	const load = (id: string) => (plugin.load as (id: string) => string | undefined)(id)
	return { transform, update, load }
}

const MARK = "globalThis[Symbol.for('stet.module')]={file:"

describe('the mark of a module', () => {
	it('says where it is, on the first line', () => {
		expect(setup('serve').transform('const a = 1', '/app/src/lib/a.ts')).toBe(
			`${MARK}"src/lib/a.ts"};const a = 1`,
		)
	})

	it.each([
		['export const a = make()', true],
		['const a = make()', true],
		['export default make()', true],
		['register()', true],
		['export const a = () => make()', false],
		["export * from './a'", false],
	])('is in a build only where something is called: %s', (code, marked) => {
		expect(setup('build').transform(code, '/app/src/a.ts') !== undefined).toBe(marked)
	})

	it.each(['/app/node_modules/x/a.js', '\0virtual:x', '/app/src/a.css'])('is not in %s', (id) => {
		expect(setup('serve').transform('make()', id)).toBeUndefined()
	})

	it('is only for the environment that defines data', () => {
		expect(setup('serve').transform('make()', '/app/src/a.ts', 'client')).toBeUndefined()
	})

	it('has the entry of waku dev say first what changed since it last ran', () => {
		const { transform, update, load } = setup('serve')
		const changes = () => {
			const id = /import '([^']+)'/.exec(transform('', '/app/src/worker.ts')!)![1]!
			return load(`\0${id}`)
		}
		expect(transform('', '/app/src/worker.ts')).not.toContain('virtual:stet/changes')
		update('/app/src/a.ts', 'delete')
		update('/app/src/b.ts', 'create')
		expect(changes()).toContain('["src/a.ts","src/b.ts"]')
		update('/app/src/c.ts')
		expect(changes()).toContain('["src/c.ts"]')
	})
})

describe('an entry that is no file', () => {
	it('gets what changed, but no mark', () => {
		const plugin = modulePlugin((id) => id === '\0virtual:stet/main')
		;(plugin.configResolved as (config: object) => void)({ root: '/app', command: 'serve' })
		const environment = {
			name: 'rsc',
			moduleGraph: { idToModuleMap: new Map(), invalidateModule: () => {} },
		}
		const run = () =>
			(plugin.transform as (code: string, id: string) => { code: string } | undefined).call(
				{ environment },
				'export {}',
				'\0virtual:stet/main',
			)?.code
		expect(run()).toBeUndefined()
		;(plugin.hotUpdate as (options: object) => unknown).call(
			{ environment },
			{ file: '/app/src/a.ts', type: 'create', modules: [] },
		)
		expect(run()).toBe("import 'virtual:stet/changes/1';export {}")
	})
})

describe('paths', () => {
	it('are imported with forward slashes on Windows', () => {
		expect(importLine('C:\\app\\src', 'lib/a.ts', path.win32)).toBe(
			'import "C:/app/src/lib/a.ts"\n',
		)
	})

	it('are told apart from those outside a Windows folder', () => {
		expect(isWithin('C:\\app\\src', 'C:/app/src/a.ts', path.win32)).toBe(true)
		expect(isWithin('C:\\app\\src', 'C:\\app\\a.ts', path.win32)).toBe(false)
		expect(isWithin('C:\\app\\src', 'D:\\src\\a.ts', path.win32)).toBe(false)
	})

	it('have forward slashes from Windows ones', () => {
		expect(sourcePath('C:\\app', 'C:\\app\\src\\lib\\a.ts', path.win32)).toBe('src/lib/a.ts')
		expect(sourcePath('C:/app', 'C:/app/src/a.ts', path.win32)).toBe('src/a.ts')
		expect(sourcePath('C:\\app', 'C:\\other\\a.ts', path.win32)).toBe('../other/a.ts')
	})
})
